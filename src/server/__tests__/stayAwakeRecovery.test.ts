import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A server killed mid-session leaves the phone awake and its old value saved.
 * The value goes back when the phone is next seen, whether it was connected
 * when the server started or came later, and whichever address it comes back
 * on. Drives the real ControlCenter, Device and settings store; only adb is
 * faked.
 */
vi.mock('../network/MacResolver', () => ({ resolveMac: vi.fn(async () => null) }));
vi.mock('dns/promises', () => ({
    lookup: vi.fn(async () => {
        throw new Error('ENOTFOUND');
    }),
}));

import { waitFor } from '../../testSupport/waitFor';
import { AdbClient } from '../AdbClient';
import { _resetPendingLabelsForTest } from '../api/pendingLabels';
import { Config } from '../Config';
import { EnvName } from '../EnvName';
import { ControlCenter } from '../goog-device/services/ControlCenter';
import { stayAwake, stayAwakeKey } from '../stayAwake';

const SERIAL = 'R58N336CRYD';
const WIFI = '10.0.0.5:5555';
const RESTORE = 'settings put global stay_on_while_plugged_in 0';

const env = { CONFIG: process.env[EnvName.CONFIG_PATH], DEPS: process.env['DEPS_PATH'] };
let dir: string;
let connected: { serial: string; state: string }[];
let settingsCommands: string[];
/** Answers a `settings` command; replaced by a test that needs a failing or silent phone. */
let onSettings: (address: string, cmd: string) => Promise<string>;
let center: ControlCenter;

const savedValue = () => Config.getInstance().db.appSettings.get(stayAwakeKey(SERIAL));

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-stayawake-'));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ webPort: 8000 }));
    process.env[EnvName.CONFIG_PATH] = path.join(dir, 'config.json');
    process.env['DEPS_PATH'] = path.join(dir, 'deps');
    Config._resetForTest();
    connected = [];
    settingsCommands = [];
    onSettings = async () => '';
    vi.spyOn(AdbClient.prototype, 'devices').mockImplementation(async () => connected);
    vi.spyOn(AdbClient.prototype, 'getProperties').mockImplementation(async () => ({ 'ro.serialno': SERIAL }));
    vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(async (address: string, cmd: string) => {
        if (!cmd.startsWith('settings ')) return '';
        settingsCommands.push(`${address} ${cmd}`);
        return onSettings(address, cmd);
    });
    (ControlCenter as unknown as { instance: ControlCenter | undefined }).instance = undefined;
    center = ControlCenter.getInstance();
});

afterEach(() => {
    for (const { serial } of connected) center.getDevice(serial)?.setState('disconnected');
    center.release();
    vi.restoreAllMocks();
    _resetPendingLabelsForTest();
    Config._resetForTest();
    for (const [key, value] of [
        [EnvName.CONFIG_PATH, env.CONFIG],
        ['DEPS_PATH', env.DEPS],
    ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('a value left by a killed server is restored when the phone is seen', () => {
    it('already connected at startup, now over Wi-Fi: found by its serial, written to its address', async () => {
        Config.getInstance().db.appSettings.set(stayAwakeKey(SERIAL), '0');
        connected = [{ serial: WIFI, state: 'device' }];

        await center.init();

        await waitFor(() => expect(savedValue()).toBeNull());
        expect(settingsCommands).toEqual([`${WIFI} ${RESTORE}`]);
    });

    it('connected later', async () => {
        Config.getInstance().db.appSettings.set(stayAwakeKey(SERIAL), '0');
        await center.init();
        expect(settingsCommands).toEqual([]);

        connected = [{ serial: SERIAL, state: 'device' }];
        await center.refreshNow();

        await waitFor(() => expect(savedValue()).toBeNull());
        expect(settingsCommands).toEqual([`${SERIAL} ${RESTORE}`]);
    });

    it('waits for a phone that is not authorized yet', async () => {
        Config.getInstance().db.appSettings.set(stayAwakeKey(SERIAL), '0');
        connected = [{ serial: SERIAL, state: 'unauthorized' }];
        await center.init();
        expect(settingsCommands).toEqual([]);

        connected = [{ serial: SERIAL, state: 'device' }];
        await center.refreshNow();

        await waitFor(() => expect(savedValue()).toBeNull());
    });

    it('a failed restore keeps the value, and the next time the phone comes online it is tried again', async () => {
        Config.getInstance().db.appSettings.set(stayAwakeKey(SERIAL), '0');
        onSettings = async () => {
            throw new Error('device offline');
        };
        connected = [{ serial: SERIAL, state: 'device' }];
        await center.init();
        await waitFor(() => expect(settingsCommands).toHaveLength(1));
        expect(savedValue()).toBe('0');

        onSettings = async () => '';
        connected = [];
        await center.refreshNow();
        connected = [{ serial: SERIAL, state: 'device' }];
        await center.refreshNow();

        await waitFor(() => expect(savedValue()).toBeNull());
    });

    it('a phone that never answers holds up neither startup nor the device list', async () => {
        Config.getInstance().db.appSettings.set(stayAwakeKey(SERIAL), '0');
        let answer!: (output: string) => void;
        onSettings = () => new Promise((resolve) => (answer = resolve));
        connected = [{ serial: SERIAL, state: 'device' }];

        await center.init();
        await waitFor(() => expect(settingsCommands).toHaveLength(1));
        connected = [...connected, { serial: 'OTHER0PHONE', state: 'device' }];
        await center.refreshNow();

        expect(center.getDevice('OTHER0PHONE')?.isConnected()).toBe(true);
        answer('');
        await waitFor(() => expect(savedValue()).toBeNull());
    });

    it('leaves a phone alone that a live session is keeping awake', async () => {
        onSettings = async (_address, cmd) => (cmd.startsWith('settings get') ? '0' : '');
        connected = [{ serial: SERIAL, state: 'device' }];
        await center.init();
        await center.getDevice(SERIAL)!.whenSighted(120_000);
        const hold = stayAwake.acquire(SERIAL);
        await waitFor(() => expect(settingsCommands).toHaveLength(2));

        // The transport drops and returns under the session.
        connected = [{ serial: SERIAL, state: 'offline' }];
        await center.refreshNow();
        connected = [{ serial: SERIAL, state: 'device' }];
        await center.refreshNow();
        await center.getDevice(SERIAL)!.whenSighted(120_000);
        await new Promise((resolve) => setImmediate(resolve));
        expect(settingsCommands.filter((line) => line.endsWith(RESTORE))).toEqual([]);

        hold.release();
        await waitFor(() => expect(savedValue()).toBeNull());
    });
});
