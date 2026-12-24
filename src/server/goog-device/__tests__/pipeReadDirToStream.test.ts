import { describe, expect, it, vi } from 'vitest';

/**
 * A directory listing ends when the server closes its channel (there is no DONE
 * frame). That close must carry the normal code 1000: code 0 is not a valid close
 * code, so the client saw `wasClean: false, code: 0` for every successful listing.
 */

const { shellRaw, execFile } = vi.hoisted(() => ({ shellRaw: vi.fn(), execFile: vi.fn() }));

// As the real one: `shell` is `shellRaw` with the ends of the output trimmed.
vi.mock('../../AdbClient', () => ({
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
        execFile.mockImplementation((...args: unknown[]) => {
            (args.at(-1) as (e: null, out: { stdout: Buffer }) => void)(null, { stdout: Buffer.from('x') });
        });
        await AdbUtils.pipePullFileToStream('device-1', '/sdcard/a.txt ', { send: vi.fn(), close: vi.fn() } as never);
        expect(execFile.mock.calls[0]![1]).toEqual(['-s', 'device-1', 'exec-out', "cat '/sdcard/a.txt '"]);
    });
});
