import { describe, expect, it, vi } from 'vitest';

/**
 * A directory listing ends when the server closes its channel (there is no DONE
 * frame). That close must carry the normal code 1000: code 0 is not a valid close
 * code, so the client saw `wasClean: false, code: 0` for every successful listing.
 */

const { shellRaw, execFile } = vi.hoisted(() => ({ shellRaw: vi.fn(), execFile: vi.fn() }));

// As the real one: `shell` is `shellRaw` with the ends of the output trimmed.
vi.mock('../../AdbClient', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../AdbClient')>()),
    AdbClient: class {
        shellRaw = shellRaw;
        shell = async (...args: unknown[]): Promise<string> => ((await shellRaw(...args)) as string).trim();
    },
}));

vi.mock('child_process', async (importOriginal) => ({
    ...(await importOriginal<typeof import('child_process')>()),
    execFile,
}));

vi.mock('../../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb' }) },
}));

import { AdbExecError } from '../../AdbClient';
import { AdbUtils } from '../AdbUtils';

const STAT_OUTPUT = '81a4 10 1700000000\n';

/** The names of the DENT frames a listing sent. */
function sentNames(send: ReturnType<typeof vi.fn>): string[] {
    return send.mock.calls.map(([frame]) => {
        const data = frame as Buffer;
        expect(data.subarray(0, 4).toString('ascii')).toBe('DENT');
        return data.subarray(20, 20 + data.readUInt32LE(16)).toString('utf-8');
    });
}

/** List `/sdcard/x` on a device whose `ls` prints this; what was sent, and the commands run. */
async function list(lsOutput: string): Promise<{ names: string[]; commands: string[] }> {
    shellRaw.mockReset();
    shellRaw.mockImplementation(async (_serial: string, command: string) =>
        command.startsWith('ls -1a') ? lsOutput : STAT_OUTPUT,
    );
    const stream = { send: vi.fn(), close: vi.fn() };
    await AdbUtils.pipeReadDirToStream('device-1', '/sdcard/x', stream as never);
    expect(stream.close).toHaveBeenCalledWith(1000);
    return { names: sentNames(stream.send), commands: shellRaw.mock.calls.map((c) => c[1] as string) };
}

describe('AdbUtils.pipeReadDirToStream', () => {
    it('closes the channel with the normal code 1000 once every entry is sent', async () => {
        shellRaw.mockImplementation(async (_serial: string, command: string) =>
            command.startsWith('ls -1a') ? 'a.txt\nb.txt\n' : '81a4 10 1700000000',
        );
        const stream = { send: vi.fn(), close: vi.fn() };

        await AdbUtils.pipeReadDirToStream('device-1', '/sdcard', stream as never);

        expect(stream.send).toHaveBeenCalledTimes(2);
        expect(stream.close).toHaveBeenCalledTimes(1);
        expect(stream.close).toHaveBeenCalledWith(1000);
    });
});

describe('file names are listed exactly', () => {
    const NAMES = ['.', '..', ' first', 'a.txt', 'a.txt ', '\ttab', 'mid  dle', 'last '];

    it('keeps the spaces a name starts or ends with, the first and the last name included', async () => {
        expect((await list(`${NAMES.join('\n')}\n`)).names).toEqual(NAMES);
        // Nothing of the output is trimmed, whichever name comes first.
        expect((await list(' first\n.\n..\nlast ')).names).toEqual([' first', '.', '..', 'last ']);
    });

    it('asks for the size and date of that very name', async () => {
        const { commands } = await list('.\n..\na.txt \n');
        const last = commands.at(-1)!;
        expect(last).toContain("'/sdcard/x/a.txt '");
        expect(last).not.toContain("'/sdcard/x/a.txt'");
    });

    it('drops the carriage returns adb puts at the end of every line, and no other', async () => {
        // One from a pseudo-terminal (Android 6 and older) or from adb.exe, two from both.
        for (const eol of ['\r\n', '\r\r\n']) {
            expect((await list(`${NAMES.join(eol)}${eol}`)).names).toEqual(NAMES);
        }
        // Only one line ends in one: it belongs to the name.
        expect((await list('.\n..\nodd\r\n')).names).toEqual(['.', '..', 'odd\r']);
        expect((await list('.\r\n..\r\nodd\r\r\n')).names).toEqual(['.', '..', 'odd\r']);
    });

    it('lists a folder of any size', async () => {
        const many = Array.from({ length: 200_000 }, (_, i) => `f${i}`);
        // Only the names are under test: no file of them is asked about.
        const each = vi
            .spyOn(AdbUtils as unknown as { statRemote: () => Promise<unknown> }, 'statRemote')
            .mockResolvedValue({ mode: 1, size: 1, mtime: 1 });
        const { names } = await list(`${many.join('\n')}\n`);
        each.mockRestore();
        expect(names).toHaveLength(many.length);
    });

    it('lists nothing for an empty output', async () => {
        expect((await list('')).names).toEqual([]);
        expect((await list('\n')).names).toEqual([]);
    });
});

describe('a name with a space at its end reaches the device whole', () => {
    it('in a STAT', async () => {
        shellRaw.mockReset();
        shellRaw.mockResolvedValue(STAT_OUTPUT);
        await AdbUtils.pipeStatToStream('device-1', '/sdcard/dir ', { send: vi.fn(), close: vi.fn() } as never);
        expect(shellRaw.mock.calls[0]![1]).toContain("'/sdcard/dir '");
    });

    it('in a download', async () => {
        shellRaw.mockReset();
        shellRaw.mockResolvedValue('1 8');
        execFile.mockImplementation((...args: unknown[]) => {
            (args.at(-1) as (e: null, out: { stdout: Buffer }) => void)(null, { stdout: Buffer.from('x') });
        });
        await AdbUtils.pipePullFileToStream('device-1', '/sdcard/a.txt ', { send: vi.fn(), close: vi.fn() } as never);
        expect(shellRaw.mock.calls[0]![1]).toContain("< '/sdcard/a.txt ' ");
        expect(execFile.mock.calls[0]![1]).toEqual([
            '-s',
            'device-1',
            'exec-out',
            expect.stringMatching(/^cat '\/sdcard\/a\.txt ' /),
        ]);
    });
});

/** As `AdbClient` throws a command that exited non-zero, was killed, or could not start. */
function adbError(stderr: string, stdout = '', kind: 'exit' | 'timeout' = 'exit'): AdbExecError {
    const args = ['-s', 'device-1', 'shell', 'the command'];
    const cause = Object.assign(new Error(`Command failed: /srv/app/adb ${args.join(' ')}\n${stderr}`), {
        stdout,
        stderr,
    });
    return new AdbExecError(kind, '/srv/app/adb', args, cause);
}

const LINK = 'a1ff 11 1700000000';
const FOLDER = '41ed 4096 1600000000';
const FILE = '81a4 777 1500000000';

/** A device: what `stat` says of each path, what each link leads to, and how `ls` answers. */
interface Device {
    /** `ls -1a`: its output, or the error it ends in. */
    ls: string | Error;
    /** `stat` of the path itself; an error if it cannot be read. */
    own?: Record<string, string | Error>;
    /** What the target command prints for a link; nothing for a broken one. */
    target?: Record<string, string | Error>;
    /** `ls -lad` of the path. */
    long?: Record<string, string | Error>;
}

interface Sent {
    frames: { code: string; text: string; tail: Buffer; mode: number }[];
    commands: string[];
    closed: unknown[];
}

async function run(device: Device, what: 'list' | 'stat' = 'list', path = '/'): Promise<Sent> {
    shellRaw.mockReset();
    shellRaw.mockImplementation(async (_serial: string, command: string) => {
        const about = /'(\/[^']*)'/.exec(command)?.[1] ?? '';
        const answer = command.startsWith('ls -1a')
            ? device.ls
            : command.startsWith('stat -L')
              ? (device.target?.[about] ?? adbError(''))
              : command.startsWith('ls -lad')
                ? (device.long?.[about] ?? adbError(`ls: ${about}: Permission denied\n`))
                : (device.own?.[about] ?? adbError(`stat: '${about}': No such file or directory\n`));
        if (answer instanceof Error) throw answer;
        return answer;
    });
    const stream = { send: vi.fn(), close: vi.fn() };
    if (what === 'list') await AdbUtils.pipeReadDirToStream('device-1', path, stream as never);
    else await AdbUtils.pipeStatToStream('device-1', path, stream as never);
    return {
        frames: stream.send.mock.calls.map(([frame]) => {
            const data = frame as Buffer;
            const code = data.subarray(0, 4).toString('ascii');
            if (code === 'STAT') return { code, text: '', tail: Buffer.alloc(0), mode: data.readUInt32LE(4) };
            const at = code === 'DENT' ? 16 : 4;
            const end = at + 4 + data.readUInt32LE(at);
            return {
                code,
                text: data.subarray(at + 4, end).toString('utf-8'),
                tail: data.subarray(end),
                mode: code === 'DENT' ? data.readUInt32LE(4) : 0,
            };
        }),
        commands: shellRaw.mock.calls.map((c) => c[1] as string),
        closed: stream.close.mock.calls.map((c) => c[0]),
    };
}

describe('links in a listing', () => {
    const device: Device = {
        ls: 'sdcard\nnotes\nbroken\nplain\n',
        own: { '/sdcard': LINK, '/notes': LINK, '/broken': LINK, '/plain': FILE },
        target: { '/sdcard': FOLDER, '/notes': FILE },
    };

    it('carry what they lead to after their name, where an older browser does not look', async () => {
        const { frames } = await run(device);
        expect(frames.map((f) => [f.code, f.text, f.mode])).toEqual([
            ['DENT', 'sdcard', 0o120777],
            ['DENT', 'notes', 0o120777],
            ['DENT', 'broken', 0o120777],
            ['DENT', 'plain', 0o100644],
        ]);
        const targets = frames.map((f) => (f.tail.length ? [0, 4, 8].map((at) => f.tail.readUInt32LE(at)) : undefined));
        expect(targets).toEqual([
            [0o40755, 4096, 1600000000],
            [0o100644, 777, 1500000000],
            undefined, // broken: it leads nowhere
            undefined, // no link
        ]);
    });

    it('are asked about in a way that needs no `stat -L`, and only they are', async () => {
        const { commands } = await run(device);
        const asked = commands.filter((c) => c.startsWith('stat -L'));
        expect(asked).toHaveLength(3);
        // Android 6 has no -L: the shell itself says what kind of thing the link leads to.
        expect(asked[0]).toContain("[ -d '/sdcard' ]");
        expect(asked[0]).toContain("[ -f '/sdcard' ]");
    });

    it('take the date of the link when only the kind of the target is known', async () => {
        const { frames } = await run({ ...device, target: { '/sdcard': '41ed 0 0' } });
        expect([0, 4, 8].map((at) => frames[0]!.tail.readUInt32LE(at))).toEqual([0o40755, 0, 1700000000]);
    });

    it('are recognized on a device that has no `stat` at all', async () => {
        const { frames } = await run({
            ls: 'sdcard\ndir\nfile\n',
            own: {},
            long: {
                '/sdcard': 'lrwxrwxrwx root root 2020-01-01 00:00 sdcard -> /storage',
                '/dir': 'drwxr-xr-x root root',
                '/file': '-rw-r--r-- root root',
            },
            target: { '/sdcard': '41ed 0 0' },
        });
        expect(frames.map((f) => f.mode)).toEqual([0o120777, 0o40755, 0o100644]);
        expect(frames[0]!.tail.readUInt32LE(0)).toBe(0o40755);
    });

    it('fail the listing, and do not pass for broken, when adb fails on one', async () => {
        const { frames } = await run({ ...device, target: { '/sdcard': adbError('error: device offline\n') } });
        expect(frames.map((f) => [f.code, f.text])).toEqual([['FAIL', 'error: device offline']]);
    });
});

describe('a STAT of a link', () => {
    it('tells what it leads to, so that the folder behind it opens', async () => {
        const sent = await run({ ls: '', own: { '/sdcard': LINK }, target: { '/sdcard': FOLDER } }, 'stat', '/sdcard');
        expect(sent.frames).toMatchObject([{ code: 'STAT', mode: 0o40755 }]);
    });

    it('tells that it is a link when it leads nowhere', async () => {
        const sent = await run({ ls: '', own: { '/broken': LINK } }, 'stat', '/broken');
        expect(sent.frames).toMatchObject([{ code: 'STAT', mode: 0o120777 }]);
    });

    it("gives the device's reason for a path that is not there", async () => {
        const sent = await run({ ls: '' }, 'stat', '/gone');
        expect(sent.frames).toMatchObject([{ code: 'FAIL', text: "stat: '/gone': No such file or directory" }]);
    });
});

describe('a folder with names that cannot be read', () => {
    const own = { '/a': FOLDER, '/b': FILE };
    const DENIED = 'ls: /init: Permission denied\nls: /lost: Permission denied\n';

    it('shows the names there are, then says that some are missing', async () => {
        const { frames, closed } = await run({ ls: adbError(DENIED, 'a\nb\n'), own });
        expect(frames.map((f) => [f.code, f.text])).toEqual([
            ['DENT', 'a'],
            ['DENT', 'b'],
            ['PART', 'ls: /init: Permission denied (+1 more)'],
        ]);
        expect(closed).toEqual([1000]);
    });

    it('says so too for a name it has but knows nothing about, which it shows', async () => {
        const { frames } = await run({ ls: 'a\nsecret\n', own: { ...own, '/secret': adbError('') } });
        expect(frames.map((f) => [f.code, f.text, f.mode])).toEqual([
            ['DENT', 'a', 0o40755],
            ['DENT', 'secret', 0],
            ['PART', 'ls: /secret: Permission denied', 0],
        ]);
    });

    it('leaves out a name that has gone since, without a word', async () => {
        const { frames } = await run({
            ls: 'a\ngone\n',
            own,
            long: { '/gone': adbError('ls: /gone: No such file or directory\n') },
        });
        expect(frames.map((f) => [f.code, f.text])).toEqual([['DENT', 'a']]);
    });

    it.each<[string, Error, string]>([
        ['when there is no name at all', adbError('ls: /data: Permission denied\n'), 'ls: /data: Permission denied'],
        ['when adb itself failed', adbError('error: device offline\n', 'a\n'), 'error: device offline'],
        ['when adb failed as well', adbError(`${DENIED}error: closed\n`, 'a\n'), 'ls: /init: Permission denied'],
        ['when nothing says why', adbError('', 'a\n'), 'adb gave no reason'],
        ['on a timeout', adbError(DENIED, 'a\n', 'timeout'), 'the device did not answer in time'],
    ])('fails as a whole %s', async (_when, ls, reason) => {
        const { frames } = await run({ ls, own });
        expect(frames.map((f) => [f.code, f.text])).toEqual([['FAIL', reason]]);
    });

    it('tells the complaints from the names where Android mixes the two, before 7', async () => {
        const line = '/ls: /init: Permission denied';
        const mixed = {
            own: { ...own, [line]: 'stat: no' },
            long: { [line]: `ls: ${line}: No such file or directory` },
        };
        const some = await run({ ...mixed, ls: 'a\nls: /init: Permission denied\n' });
        expect(some.frames.map((f) => [f.code, f.text])).toEqual([
            ['DENT', 'a'],
            ['PART', 'ls: /init: Permission denied'],
        ]);
        const none = await run({ ...mixed, ls: 'ls: /init: Permission denied\n' });
        expect(none.frames.map((f) => [f.code, f.text])).toEqual([['FAIL', 'ls: /init: Permission denied']]);
    });

    it('says so for a name that is no text, which nothing can be asked about', async () => {
        const gone = 'ls: /\ufffd: No such file or directory';
        const { frames } = await run({ ls: 'a\n\ufffd\n', own, long: { '/\ufffd': adbError(`${gone}\n`) } });
        expect(frames.map((f) => [f.code, f.text])).toEqual([
            ['DENT', 'a'],
            ['PART', gone],
        ]);
    });

    it('lists a file over 4 GB, whose size the protocol cannot hold', async () => {
        const { frames } = await run({ ls: 'film.mkv\n', own: { '/film.mkv': '81a4 5000000000 1700000000' } });
        expect(frames.map((f) => [f.code, f.text, f.mode])).toEqual([['DENT', 'film.mkv', 0o100644]]);
    });

    it('fails as a whole when adb fails half way through the names', async () => {
        const { frames } = await run({
            ls: 'a\nb\n',
            own: { '/a': FOLDER, '/b': adbError('error: closed\n') },
            long: { '/b': adbError('error: closed\n') },
        });
        expect(frames.at(-1)).toMatchObject({ code: 'FAIL', text: 'error: closed' });
    });
});
