import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdbClient, AdbExecError, DEFAULT_TIMEOUT_MS } from '../AdbClient';
import { DeviceDiscoveryApi } from '../api/DeviceDiscoveryApi';
import { Config } from '../Config';
import { EnvName } from '../EnvName';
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

describe('a delete that the device does not confirm', () => {
    const UNKNOWN = 'refused: the device did not say where this folder really is';

    it.each<[string, string, string]>([
        ['no answer', '', UNKNOWN],
        ['an answer that is not one', 'hello', 'hello'],
        ['a folder it cannot place', 'unknown', UNKNOWN],
        ['a protected folder', 'protected /data', 'refusing to delete a protected root: /data'],
        ['a folder it cannot enter', '/system/bin/sh: cd: /x/y: Permission denied', 'Permission denied'],
        ['a folder that is gone', '/system/bin/sh: cd: /x/y: No such file or directory', 'No such file or directory'],
        ['a file it cannot remove', 'rm: ./a.txt: Read-only file system', 'Read-only file system'],
        ['a file inside that it cannot remove', 'rm: inner: Permission denied', 'rm: inner: Permission denied'],
        ['a word that only looks like yes', 'rm: ./a.txt: deleted', 'deleted'],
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

    it('keeps the command short enough for an Android before 7, which takes 4096 bytes', async () => {
        device();
        await remove(`${home}/a.txt`);
        const command = vi.mocked(AdbClient.prototype.shell).mock.calls[0]![1];
        expect(command.length - 2 * home.length).toBeLessThan(2048);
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
