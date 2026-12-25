// @vitest-environment node

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { shell, execFile } = vi.hoisted(() => ({ shell: vi.fn(), execFile: vi.fn() }));

vi.mock('../../AdbClient', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../AdbClient')>()),
    AdbClient: class {
        shell = shell;
    },
}));
vi.mock('child_process', async (importOriginal) => ({
    ...(await importOriginal<typeof import('child_process')>()),
    execFile,
}));
vi.mock('../../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb' }) },
}));

import { waitFor } from '../../../testSupport/waitFor';
import { AdbDaemonManager } from '../../AdbDaemonManager';
import { AdbUtils } from '../AdbUtils';

const LIMIT = 50 * 1024 * 1024;
const TOO_BIG = 'files over 50 MB cannot be downloaded yet';
const PATH = '/sdcard/a.txt';

type Callback = (error: Error | null, result?: { stdout: Buffer; stderr: Buffer }) => void;

/** Download a file: what arrived in the browser, or why nothing did. */
async function pull(file = PATH): Promise<{ file: string } | { failed: string }> {
    const stream = { send: vi.fn(), close: vi.fn() };
    await AdbUtils.pipePullFileToStream('device-1', file, stream as never);
    expect(stream.close).toHaveBeenCalledTimes(1);
    const frames = stream.send.mock.calls.map(([frame]) => frame as Buffer);
    const codes = frames.map((f) => f.subarray(0, 4).toString('ascii'));
    if (codes.at(-1) === 'FAIL') {
        // Nothing of it before that, which could pass for the file.
        expect(codes).toEqual(['FAIL']);
        return { failed: frames[0]!.subarray(8).toString('utf8') };
    }
    expect(codes.at(-1)).toBe('DONE');
    expect(codes.slice(0, -1).every((code) => code === 'DATA')).toBe(true);
    return { file: Buffer.concat(frames.slice(0, -1).map((f) => f.subarray(4))).toString('latin1') };
}

/**
 * A device that gives this size and number of blocks for the file, or says why it
 * cannot open it, and then sends this content, with this exit code of its `cat`.
 */
function device(about: string, content = '', code: number | 'cut off' = 0): void {
    shell.mockResolvedValue(about);
    execFile.mockImplementation((...args: unknown[]) => {
        const command = (args[1] as string[]).at(-1)!;
        const mark = /echo "(\w+) \$\?"/.exec(command)?.[1] ?? '';
        const end = code === 'cut off' || !mark ? '' : `${mark} ${code}\n`;
        (args.at(-1) as Callback)(null, { stdout: Buffer.from(content + end, 'latin1'), stderr: Buffer.alloc(0) });
    });
}

beforeEach(() => {
    shell.mockReset();
    execFile.mockReset();
});
afterEach(() => AdbDaemonManager._resetForTest());

describe('a download', () => {
    it('is the file, and nothing but the file', async () => {
        device('5 8', 'a\r\n\xff\0');
        await expect(pull()).resolves.toEqual({ file: 'a\r\n\xff\0' });
    });

    // The flag does nothing off Windows, so what node is asked for is all there is to check.
    it('asks for no console window on Windows', async () => {
        device('5 8', 'hello');
        await pull();
        expect(execFile.mock.calls[0]![2]).toMatchObject({ windowsHide: true });
    });

    it.each([
        ['is killed', () => Object.assign(new Error('Command failed: adb'), { killed: true, signal: 'SIGKILL' })],
        ['ends by itself, as its server has gone', () => null],
    ])(
        'says that adb is stopped, and never that the file is done, when adb stops under it and %s',
        async (_how, end) => {
            device('5 8');
            let finish!: () => void;
            execFile.mockImplementation((...args: unknown[]) => {
                finish = () =>
                    (args.at(-1) as Callback)(end(), { stdout: Buffer.from('hel'), stderr: Buffer.alloc(0) });
            });
            const pulled = pull();
            await waitFor(() => expect(execFile).toHaveBeenCalled());

            AdbDaemonManager.keepStopped();
            finish();

            await expect(pulled).resolves.toEqual({
                failed: 'adb is stopped while the server shuts down or an update replaces files',
            });
        },
    );

    it('is not started when adb was stopped while the device was asked about the file', async () => {
        device('5 8', 'hello');
        shell.mockImplementation(async () => {
            AdbDaemonManager.keepStopped();
            return '5 8';
        });
        await expect(pull()).resolves.toEqual({
            failed: 'adb is stopped while the server shuts down or an update replaces files',
        });
        expect(execFile).not.toHaveBeenCalled();
    });

    it('may be an empty file', async () => {
        device('0 0');
        await expect(pull()).resolves.toEqual({ file: '' });
    });

    it.each([
        ['refuses', "/system/bin/sh: can't open /sdcard/a.txt: Permission denied", 'Permission denied'],
        [
            'no longer has',
            "/system/bin/sh: can't open /sdcard/a.txt: No such file or directory",
            'No such file or directory',
        ],
        ['says something else about', 'odd', 'odd'],
        ['says nothing about', '', 'the device did not say whether the file can be read'],
    ])('fails with the reason for a file the device %s', async (_what, answer, reason) => {
        device(answer, 'cat: /sdcard/a.txt: Permission denied\n');
        await expect(pull()).resolves.toEqual({ failed: reason });
        expect(execFile).not.toHaveBeenCalled();
    });

    it('fails for a file that goes, or fails, once it is being read', async () => {
        device('5 8', '', 1);
        await expect(pull()).resolves.toEqual({ failed: 'the device could not read the whole file' });
    });

    it('fails when the connection ends before the file does', async () => {
        device('5 8', 'hello', 'cut off');
        await expect(pull()).resolves.toEqual({ failed: 'the connection ended before the whole file had arrived' });
    });

    it('fails for a file that became smaller meanwhile', async () => {
        device('5000000 9768', 'hello');
        await expect(pull()).resolves.toEqual({
            failed: 'only 5 of 5000000 bytes arrived: the file became smaller while it was read',
        });
    });

    it('takes what a file that is being written had grown to', async () => {
        device('5 8', 'hello, and more');
        await expect(pull()).resolves.toEqual({ file: 'hello, and more' });
    });

    it.each([
        ['none, as under /proc', '0 0'],
        ['a page, as under /sys', '4096 0'],
    ])('takes a file that the kernel makes up, whose size is said to be %s', async (_size, about) => {
        device(about, 'made up\n');
        await expect(pull()).resolves.toEqual({ file: 'made up\n' });
    });

    it.each([LIMIT + 1, 2 ** 32 + 5])('of %i bytes is refused before it is read', async (size) => {
        device(`${size} 8`, 'hello');
        await expect(pull()).resolves.toEqual({ failed: TOO_BIG });
        expect(execFile).not.toHaveBeenCalled();
    });

    it('of the most there can be is not cut short by what the server adds to it', async () => {
        device(`${LIMIT} 102400`);
        await pull();
        expect((execFile.mock.calls[0]![2] as { maxBuffer: number }).maxBuffer).toBeGreaterThan(LIMIT);
    });

    it('that grows past that while it is read says the same', async () => {
        device('5 8');
        execFile.mockImplementation((...args: unknown[]) => {
            const error = new RangeError('stdout maxBuffer length exceeded');
            (args.at(-1) as Callback)(Object.assign(error, { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }));
        });
        await expect(pull()).resolves.toEqual({ failed: TOO_BIG });
    });
});

// The commands themselves, in a real shell. The device is a Linux with a /proc and
// a /sys, so only a Linux can stand in for it.
describe.runIf(process.platform === 'linux')('a download, by the commands the device runs', () => {
    let dir = '';
    let bin = '';

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wspull-'));
        bin = path.join(dir, 'bin');
        fs.mkdirSync(bin);
        const { spawnSync } = await vi.importActual<typeof import('child_process')>('child_process');
        const run = (command: string, merged: boolean): Buffer => {
            const env = { PATH: `${bin}:${process.env['PATH']}` };
            // As `adb exec-out`: what the command complains about is in its output.
            const result = spawnSync('/bin/sh', ['-c', merged ? `{ ${command}\n} 2>&1` : command], { env });
            return result.stdout;
        };
        shell.mockImplementation(async (_serial: string, command: string) => run(command, false).toString().trim());
        execFile.mockImplementation((...args: unknown[]) => {
            const stdout = run((args[1] as string[]).at(-1)!, true);
            (args.at(-1) as Callback)(null, { stdout, stderr: Buffer.alloc(0) });
        });
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it.each(['a.txt', "it's", ' b ', '-n', 'two\nlines', '$(x)'])('brings the file and its bytes: %j', async (name) => {
        const content = Buffer.from(Array.from({ length: 70_000 }, (_, i) => i % 256));
        fs.writeFileSync(path.join(dir, name), content);
        await expect(pull(path.join(dir, name))).resolves.toEqual({ file: content.toString('latin1') });
    });

    it('brings an empty file', async () => {
        fs.writeFileSync(path.join(dir, 'empty'), '');
        await expect(pull(path.join(dir, 'empty'))).resolves.toEqual({ file: '' });
    });

    it.each(['with', 'without'])('follows a link to the file, on a device %s `stat -L`', async (l) => {
        if (l === 'without') {
            const stat =
                '#!/bin/sh\n[ "$1" = -L ] && { echo "stat: Unknown option L" >&2; exit 1; }\nexec /usr/bin/stat "$@"\n';
            fs.writeFileSync(path.join(bin, 'stat'), stat, { mode: 0o755 });
        }
        fs.writeFileSync(path.join(dir, 'file'), 'what the link leads to');
        fs.symlinkSync('file', path.join(dir, 'link'));
        await expect(pull(path.join(dir, 'link'))).resolves.toEqual({ file: 'what the link leads to' });
    });

    it('never brings the words of an error', async () => {
        fs.symlinkSync('nowhere', path.join(dir, 'broken'));
        for (const name of ['gone', 'broken', 'bin']) {
            expect(await pull(path.join(dir, name))).toHaveProperty('failed');
        }
    });

    it('brings what the kernel makes up', async () => {
        const version = fs.readFileSync('/proc/version', 'latin1');
        await expect(pull('/proc/version')).resolves.toEqual({ file: version });
        const mtu = fs.readFileSync('/sys/class/net/lo/mtu', 'latin1');
        expect(fs.statSync('/sys/class/net/lo/mtu').size).toBeGreaterThan(mtu.length);
        await expect(pull('/sys/class/net/lo/mtu')).resolves.toEqual({ file: mtu });
    });
});
