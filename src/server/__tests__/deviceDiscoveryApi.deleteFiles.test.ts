import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdbClient, AdbExecError, DEFAULT_TIMEOUT_MS } from '../AdbClient';
import { DeviceDiscoveryApi } from '../api/DeviceDiscoveryApi';
import { Config } from '../Config';
import { EnvName } from '../EnvName';
import { deleteCommand } from '../goog-device/deleteOnDevice';
import { Logger } from '../Logger';
import { makeReqRes } from './helpers/httpMock';

// The CONFIG_PATH + DEPS_PATH harness of deviceDiscoveryApi.connect.test.ts.
const saved = { CONFIG: process.env[EnvName.CONFIG_PATH], DEPS: process.env['DEPS_PATH'] };
let dir = '';

function setup(): void {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsdel-'));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ webPort: 8000 }));
    process.env[EnvName.CONFIG_PATH] = path.join(dir, 'config.json');
    process.env['DEPS_PATH'] = path.join(dir, 'deps');
    Config._resetForTest();
}

afterEach(() => {
    vi.restoreAllMocks();
    Config._resetForTest();
    if (saved.CONFIG === undefined) delete process.env[EnvName.CONFIG_PATH];
    else process.env[EnvName.CONFIG_PATH] = saved.CONFIG;
    if (saved.DEPS === undefined) delete process.env['DEPS_PATH'];
    else process.env['DEPS_PATH'] = saved.DEPS;
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('DeviceDiscoveryApi /api/devices/files/delete', () => {
    it("answers the device's reason for a path it could not delete, not the command", async () => {
        setup();
        const stderr = 'rm: /system/a: Read-only file system\n';
        const cause = Object.assign(new Error(`Command failed: /srv/adb shell rm\n${stderr}`), { stderr });
        vi.spyOn(AdbClient.prototype, 'shell').mockRejectedValue(
            new AdbExecError('exit', '/srv/adb', ['shell'], cause),
        );
        const r = makeReqRes('POST', '/api/devices/files/delete', { udid: 'serial-1', paths: ['/system/a'] });
        await new DeviceDiscoveryApi().handle(r.req, r.res);
        expect(r.getStatus()).toBe(207);
        expect(r.getJson()).toEqual({
            success: false,
            errors: [{ path: '/system/a', error: 'rm: /system/a: Read-only file system' }],
        });
    });

    it.each<[string, () => Promise<string>]>([
        ['is not confirmed', async () => 'rm: /sdcard/private: no'],
        ['fails', () => Promise.reject(new Error('rm /sdcard/private'))],
    ])('a delete that %s: the log has neither the path nor a serial that cannot be one', async (_what, answer) => {
        setup();
        vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(answer);
        const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
        for (const udid of ['serial-1', 'no\nserial']) {
            const r = makeReqRes('POST', '/api/devices/files/delete', { udid, paths: ['/sdcard/private'] });
            await new DeviceDiscoveryApi().handle(r.req, r.res);
        }
        const lines = logged.mock.calls.map((args) => args.join(' '));
        expect(lines).toEqual([
            expect.stringContaining('delete failed (serial-1)'),
            expect.stringContaining('delete failed ((no serial: 9 characters))'),
        ]);
        expect(lines.join()).not.toContain('private');
    });

    it('deletes the very names it was given, a space at either end included', async () => {
        setup();
        const shell = vi.spyOn(AdbClient.prototype, 'shell').mockResolvedValue('deleted');

        const r = makeReqRes('POST', '/api/devices/files/delete', {
            udid: 'serial-1',
            paths: ['/sdcard/x/a.txt ', '/sdcard/x/ a.txt'],
        });
        await new DeviceDiscoveryApi().handle(r.req, r.res);

        expect(r.getStatus()).toBe(200);
        expect(shell).toHaveBeenCalledTimes(2);
        for (const [i, name] of ['a.txt ', ' a.txt'].entries()) {
            const [serial, command] = shell.mock.calls[i]!;
            expect(serial).toBe('serial-1');
            expect(command).toContain("cd '/sdcard/x' &&");
            expect(command).toContain(`rm -rf './${name}' &&`);
        }
    });
});

/** Ask to delete one path; the status, and the reason if it was not deleted. */
async function remove(target: string): Promise<{ status: number; error?: string }> {
    const r = makeReqRes('POST', '/api/devices/files/delete', { udid: 'serial-1', paths: [target] });
    await new DeviceDiscoveryApi().handle(r.req, r.res);
    const { errors } = r.getJson() as { errors?: { path: string; error: string }[] };
    if (errors) expect(errors.map((e) => e.path)).toEqual([target]);
    return { status: r.getStatus(), ...(errors && { error: errors[0]!.error }) };
}

describe('a delete that takes longer than other commands may', () => {
    it('has no time limit, and only the delete has none', async () => {
        setup();
        const shell = vi.spyOn(AdbClient.prototype, 'shell').mockResolvedValue('deleted');
        await expect(remove('/x/y/many')).resolves.toEqual({ status: 200 });
        expect(shell.mock.calls[0]![2]).toBe(0);
        expect(DEFAULT_TIMEOUT_MS.shell).toBeGreaterThan(0);
    });
});

describe('a delete whose device goes away', () => {
    const lost = (stderr: string): AdbExecError =>
        new AdbExecError('exit', 'adb', ['shell'], Object.assign(new Error('Command failed: adb'), { stderr }));

    it.each<[string, () => Promise<string>, object]>([
        [
            'without a word, before Android 7',
            async () => '',
            { error: 'the device gave no answer; part of it may be deleted', unsure: true },
        ],
        [
            'without a word, from Android 7 on',
            async () => {
                throw lost('');
            },
            { error: 'the device gave no answer; part of it may be deleted', unsure: true },
        ],
        [
            'because its adb was killed',
            async () => {
                const cause = Object.assign(new Error('Command failed: adb'), { stderr: '', signal: 'SIGABRT' });
                throw new AdbExecError('unknown', 'adb', ['shell'], cause);
            },
            { error: 'the device gave no answer; part of it may be deleted', unsure: true },
        ],
        [
            'though it was never asked, because adb did not start',
            async () => {
                throw new AdbExecError('exit', 'adb', ['start-server'], new Error('port 5037 is taken'));
            },
            { error: 'port 5037 is taken' },
        ],
        [
            'before the delete began',
            async () => {
                throw lost("adb: device 'serial-1' not found\n");
            },
            { error: "adb: device 'serial-1' not found" },
        ],
    ])('says what is known: %s', async (_when, answer, expected) => {
        setup();
        vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(answer);
        const r = makeReqRes('POST', '/api/devices/files/delete', { udid: 'serial-1', paths: ['/x/y/many'] });
        await new DeviceDiscoveryApi().handle(r.req, r.res);
        expect(r.getStatus()).toBe(207);
        expect(r.getJson()).toEqual({ success: false, errors: [{ path: '/x/y/many', ...expected }] });
    });
});

describe('a delete that the device does not confirm', () => {
    const UNKNOWN = 'refused: the device did not say where this folder really is';

    it.each<[string, string, string]>([
        ['no answer', '', 'the device gave no answer; part of it may be deleted'],
        ['an answer that is not one', 'hello', 'hello'],
        ['a folder it cannot place', 'unknown', UNKNOWN],
        ['a protected folder', 'protected /data', 'refusing to delete a protected root: /data'],
        [
            'a whole card',
            'volume /storage/1234-ABCD',
            "refusing to delete a whole SD card, USB drive or other storage: /storage/1234-ABCD. Select what is on it instead, or format it in the phone's settings",
        ],
        ['a folder it cannot enter', '/system/bin/sh: cd: /x/y: Permission denied', 'Permission denied'],
        ['a folder that is gone', '/system/bin/sh: cd: /x/y: No such file or directory', 'No such file or directory'],
        ['a file it cannot remove', 'rm: ./a.txt: Read-only file system', 'Read-only file system'],
        // Android's `rm` names a file inside by its bare name, and the item itself as it was given: with `./`.
        [
            'a file inside that it cannot remove',
            'rm: inner: Permission denied',
            'rm: inner: Permission denied; the rest of it may be deleted',
        ],
        [
            'a file inside that is called the same as its folder',
            'rm: a.txt: Permission denied',
            'rm: a.txt: Permission denied; the rest of it may be deleted',
        ],
        ['the folder itself, whatever is in it', 'rm: ./a.txt: Directory not empty', 'Directory not empty'],
        [
            'a file inside a folder, where rm goes on with the rest',
            'rm: ./a.txt/locked: Permission denied',
            'rm: ./a.txt/locked: Permission denied; the rest of it may be deleted',
        ],
        ['a word that only looks like yes', 'rm: ./a.txt: deleted', 'deleted'],
        [
            'a protected folder whose name ends like a yes',
            'protected /data/x\ndeleted',
            'refusing to delete a protected root: /data/x\ndeleted',
        ],
        [
            'a whole card whose name ends like a yes',
            'volume /storage/x\ndeleted',
            "refusing to delete a whole SD card, USB drive or other storage: /storage/x\ndeleted. Select what is on it instead, or format it in the phone's settings",
        ],
    ])('is reported as failed: %s', async (_what, answer, error) => {
        setup();
        vi.spyOn(AdbClient.prototype, 'shell').mockResolvedValue(answer);
        await expect(remove('/x/y/a.txt')).resolves.toEqual({ status: 207, error });
    });
});

// The command itself, in a real shell, on a real folder. The device is a Linux with
// a /proc, so only a Linux can stand in for it. `rm` is never the real one: PATH
// holds nothing but the stand-ins below, and `rm` there writes down where it was
// run, by the kernel's word, and with what.
describe.runIf(process.platform === 'linux')('where a delete reaches on the device', () => {
    let bin = '';
    let home = '';
    const script = (name: string, body: string): void =>
        fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    /** Every `rm`: the folder it ran in, then its arguments. */
    const removals = (): string[][] => {
        const file = path.join(bin, 'removed');
        if (!fs.existsSync(file)) return [];
        return fs
            .readFileSync(file, 'utf8')
            .split('\0\0')
            .filter(Boolean)
            .map((call) => call.split('\0'));
    };

    function device(): void {
        setup();
        bin = path.join(dir, 'bin');
        fs.mkdirSync(bin);
        home = path.join(fs.realpathSync(dir), 'home');
        fs.mkdirSync(home);
        script('readlink', '/usr/bin/readlink "$@"');
        script('rm', `{ /usr/bin/readlink -z /proc/self/cwd; printf '%s\\0' "$@"; printf '\\0'; } >> '${bin}/removed'`);
        vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(async (_serial, command) => {
            const run = spawnSync('/bin/sh', ['-c', command], { env: { PATH: bin }, encoding: 'utf8' });
            if (run.status === 0) return run.stdout.trim();
            const cause = Object.assign(new Error('Command failed'), { stdout: run.stdout, stderr: run.stderr });
            throw new AdbExecError('exit', 'adb', [command], cause);
        });
    }

    it.each(['plain', ' space ', '-rf', "it's", 'a"b', 'two\nlines', 'ends\n', '$(touch x)', '*', 'back\\slash'])(
        'removes the item itself, in its folder, whatever the two are called: %j',
        async (name) => {
            device();
            const folder = path.join(home, name);
            fs.mkdirSync(folder);
            await expect(remove(`${folder}/${name}`)).resolves.toEqual({ status: 200 });
            expect(removals()).toEqual([[folder, '-rf', `./${name}`]]);
        },
    );

    it('refuses a protected folder that a link leads to, under its real name', async () => {
        device();
        fs.symlinkSync('/', path.join(home, 'root'));
        fs.symlinkSync('root', path.join(home, 'again'));
        for (const [target, real] of [
            [`${home}/root/sdcard`, '/sdcard'],
            [`${home}/again/vendor`, '/vendor'],
            ['/proc/self/root/sdcard', '/sdcard'],
        ]) {
            await expect(remove(target!)).resolves.toEqual({
                status: 207,
                error: `refusing to delete a protected root: ${real}`,
            });
        }
        expect(removals()).toEqual([]);
    });

    it.each([
        ['/data/media', '10', true],
        ['/data/media', '99999', true],
        ['/storage/emulated', '10', true],
        ['/mnt/user/10/emulated', '0', true],
        ['/mnt/user/0/emulated', '10', true],
        ['/mnt/user/12345/emulated', '11', true],
        ['/mnt/user/10', 'emulated', true],
        ['/storage/self', 'primary', true],
        ['/storage/self', 'other', false],
        ['/data/media', '100000', false],
        ['/data/media', '1 0', false],
        ['/data/media/10', 'x', false],
        ['/data/media/10', '10', false],
        ['/data/media/10/Download', '10', false],
        ['/mnt/user/10/emulated/0', "it's 10", false],
        ['/mnt/user/10/emulated/0/a b/*', '0', false],
    ])('knows the storage of any user of the phone, reached over a link: %s, %s', async (real, name, refused) => {
        device();
        // This machine has no such folder: the kernel's word for where the shell is stands in for it.
        script('readlink', `printf '%s\\n' '${real}'`);
        const target = `${home}/${name}`;
        await expect(remove(target)).resolves.toEqual(
            refused ? { status: 207, error: `refusing to delete a protected root: ${real}/${name}` } : { status: 200 },
        );
        expect(removals()).toEqual(refused ? [] : [[home, '-rf', `./${name}`]]);
    });

    it.each([
        ['/storage', '1234-ABCD', true],
        ['/storage', 'public:179,1', true],
        ['/storage', 'sdcard0', true],
        ['/storage', 'a\nb', true],
        ['/storage', 'x\ndeleted', true],
        ['/storage', '*', true],
        ['/mnt', 'external_sd', true],
        ['/mnt/media_rw', '1234-ABCD', true],
        ['/mnt/shell', '1234-ABCD', true],
        ['/mnt/runtime/full', '1234-ABCD', true],
        ['/mnt/user/10', '1234-ABCD', true],
        ['/mnt/pass_through/99999', '1234-ABCD', true],
        ['/mnt/expand', '6f1c3a52', true],
        ['/mnt/expand/6f1c3a52', 'media', true],
        ['/mnt/expand/6f1c3a52/media', '10', true],
        ['/storage/1234-ABCD', 'a.txt', false],
        ['/storage/1234-ABCD', 'DCIM', false],
        ['/storage/1234-ABCD/Android/data', 'x', false],
        ['/storage/1234-ABCD', '1234-ABCD', false],
        ['/storage/1234-ABCD', 'media', false],
        ['/storage/1234-ABCD/DCIM/x y', '10', false],
        ['/mnt/media_rw/1234-ABCD', 'DCIM', false],
        ['/mnt/user/10/1234-ABCD/Android/data', 'x', false],
        ['/storage/emulated/0', '1234-ABCD', false],
        ['/storage/emulated/0/Android/data', 'x', false],
        ['/mnt/user/123456', '1234-ABCD', false],
        ['/mnt/expand/6f1c3a52/media/0', 'a.txt', false],
        ['/mnt/expand/6f1c3a52/local', 'media', false],
        ['/x/storage', '1234-ABCD', false],
    ])('knows a whole card or drive by its real place, reached over a link: %s, %j', async (real, name, refused) => {
        device();
        script('readlink', `printf '%s\\n' '${real}'`);
        const error =
            `refusing to delete a whole SD card, USB drive or other storage: ${real}/${name}. ` +
            "Select what is on it instead, or format it in the phone's settings";
        await expect(remove(`${home}/${name}`)).resolves.toEqual(refused ? { status: 207, error } : { status: 200 });
        expect(removals()).toEqual(refused ? [] : [[home, '-rf', `./${name}`]]);
    });

    it('removes a link to a card from elsewhere, and nothing behind it', async () => {
        device();
        fs.symlinkSync('/storage/1234-ABCD', path.join(home, 'card'));
        await expect(remove(`${home}/card`)).resolves.toEqual({ status: 200 });
        expect(removals()).toEqual([[home, '-rf', './card']]);
    });

    it('keeps the command short enough for an Android before 7, which takes 4096 bytes', () => {
        // As adb sends it: `shell:` before it, a zero after it.
        const sent = (target: string): number => Buffer.byteLength(`shell:${deleteCommand(target)}\0`);
        // The longest name there can be, 255 bytes, in folders of 1,000 bytes together.
        const long = `/sdcard${'/\u00e4\u00e4\u00e4\u00e4 bc'.repeat(83)}`;
        const name = `${'\u00e4'.repeat(127)}b`;
        expect(Buffer.byteLength(name)).toBe(255);
        expect(Buffer.byteLength(long)).toBeGreaterThan(1000);
        expect(sent(`${long}/${name}`)).toBeLessThan(4096);
        expect(sent('/sdcard/Download/a.txt')).toBeLessThan(2560);
    });

    it('removes a link to such a folder: the link is what was asked for', async () => {
        device();
        fs.symlinkSync('/', path.join(home, 'root'));
        await expect(remove(`${home}/root`)).resolves.toEqual({ status: 200 });
        expect(removals()).toEqual([[home, '-rf', './root']]);
    });

    it.each(['sdcard', 'keep'])(
        'stays in the folder it checked when that turns into a link before the delete: %s',
        async (name) => {
            device();
            const folder = path.join(home, 'folder');
            fs.mkdirSync(folder);
            // The check has its answer; now the folder is moved away, and a link to / has its name.
            script('readlink', `/usr/bin/readlink "$@"; /bin/mv '${folder}' '${home}/moved'; /bin/ln -s / '${folder}'`);
            await expect(remove(`${folder}/${name}`)).resolves.toEqual({ status: 200 });
            expect(fs.readlinkSync(folder)).toBe('/');
            expect(removals()).toEqual([[`${home}/moved`, '-rf', `./${name}`]]);
        },
    );

    it('checks the folder it is in when a link takes its name before the check', async () => {
        device();
        fs.symlinkSync('/', path.join(home, 'folder'));
        // The shell is in / by now; the name leads to a harmless folder when it asks.
        script('readlink', `/bin/rm '${home}/folder'; /bin/mkdir '${home}/folder'; /usr/bin/readlink "$@"`);
        await expect(remove(`${home}/folder/sdcard`)).resolves.toEqual({
            status: 207,
            error: 'refusing to delete a protected root: /sdcard',
        });
        expect(removals()).toEqual([]);
    });

    it.each([
        ['fails', 'exit 1'],
        ['says nothing', 'true'],
        ['answers an empty line', 'echo'],
        ['answers something else', 'echo "(unreachable)/x"'],
    ])('refuses when the question for the real path %s', async (_how, answer) => {
        device();
        script('readlink', answer);
        await expect(remove(`${home}/a.txt`)).resolves.toEqual({
            status: 207,
            error: 'refused: the device did not say where this folder really is',
        });
        expect(removals()).toEqual([]);
    });

    it('refuses in a folder that is not there, and one that is a file', async () => {
        device();
        fs.writeFileSync(path.join(home, 'file'), '');
        for (const target of [`${home}/gone/a.txt`, `${home}/file/a.txt`]) {
            const { status, error } = await remove(target);
            expect(status).toBe(207);
            expect(error).toBeTruthy();
        }
        expect(removals()).toEqual([]);
    });

    it('does not call it deleted when rm fails', async () => {
        device();
        script('rm', 'echo "rm: $2: Read-only file system" >&2; exit 1');
        await expect(remove(`${home}/a.txt`)).resolves.toEqual({ status: 207, error: 'Read-only file system' });
    });
});
