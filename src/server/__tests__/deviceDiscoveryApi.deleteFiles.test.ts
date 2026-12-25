import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdbClient, AdbExecError } from '../AdbClient';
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
        const shell = vi.spyOn(AdbClient.prototype, 'shell').mockResolvedValue('');

        const r = makeReqRes('POST', '/api/devices/files/delete', {
            udid: 'serial-1',
            paths: ['/sdcard/x/a.txt ', '/sdcard/x/ a.txt'],
        });
        await new DeviceDiscoveryApi().handle(r.req, r.res);

        expect(r.getStatus()).toBe(200);
        expect(shell.mock.calls).toEqual([
            ['serial-1', "rm -rf '/sdcard/x/a.txt '"],
            ['serial-1', "rm -rf '/sdcard/x/ a.txt'"],
        ]);
    });
});
