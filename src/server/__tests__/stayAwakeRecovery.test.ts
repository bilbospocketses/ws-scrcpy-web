import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A server killed mid-session leaves the phone awake and its old value saved.
 * The value goes back when the phone is connected, whether it was when the
 * server started or came later, and whichever address it comes back on. A
 * restore that failed is tried again on every device poll. Drives the real ControlCenter, Device and settings store; only adb is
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
import { liveStreams } from '../liveStreams';
import { stayAwake, stayAwakeKey } from '../stayAwake';
import { isAboutSetting, ON, onPhone, restore } from './helpers/phoneSetting';

const SERIAL = 'R58N336CRYD';
const WIFI = '10.0.0.5:5555';
const RESTORE = restore('0');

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
    onSettings = async () => '0\n';
    vi.spyOn(AdbClient.prototype, 'devices').mockImplementation(async () => connected);
    vi.spyOn(AdbClient.prototype, 'getProperties').mockImplementation(async () => ({ 'ro.serialno': SERIAL }));
    vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(async (address: string, cmd: string) => {
        if (!isAboutSetting(cmd)) return '';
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

        onSettings = async () => '0\n';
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
        answer('0\n');
        await waitFor(() => expect(savedValue()).toBeNull());
    });

    describe('while the phone stays connected, on every poll', () => {
        /** The phone itself: the setting's value, and the addresses it answers at. */
        let value: string;
        let answersAt: Set<string>;

        beforeEach(() => {
            value = '0';
            answersAt = new Set();
            onSettings = async (address, cmd) => {
                if (!answersAt.has(address)) throw new Error(`device '${address}' not found`);
                const done = onPhone(cmd, value);
                value = done.value;
                return done.output;
            };
        });

        /** Connect the phone at `addresses`, in that order, and hold it awake over `held`. */
        async function heldOver(addresses: string[], held: string) {
            connected = addresses.map((serial) => ({ serial, state: 'device' }));
            for (const address of addresses) answersAt.add(address);
            await center.init();
            for (const address of addresses) await center.getDevice(address)!.whenSighted(120_000);
            const hold = stayAwake.acquire(held);
            await waitFor(() => expect(value).toBe('7'));
            return hold;
        }

        async function poll(): Promise<void> {
            await center.refreshNow();
            expect(await stayAwake.drain(120_000)).toEqual([]);
        }

        // Review round 3, case A.
        it('a USB phone that dropped mid-stream and was back before the next poll', async () => {
            const hold = await heldOver([SERIAL], SERIAL);
            answersAt.delete(SERIAL);
            hold.release();
            expect(await stayAwake.drain(120_000)).toEqual([]);
            expect(value).toBe('7');

            // Back before `adb devices` is asked again: no poll sees a change.
            answersAt.add(SERIAL);
            await poll();

            expect(value).toBe('0');
            expect(savedValue()).toBeNull();
        });

        // Review round 3, case B.
        it('a phone on USB and Wi-Fi whose Wi-Fi went away for good', async () => {
            const hold = await heldOver([SERIAL, WIFI], WIFI);
            answersAt.delete(WIFI);
            hold.release();
            expect(await stayAwake.drain(120_000)).toEqual([]);

            connected = [{ serial: SERIAL, state: 'device' }];
            await poll();

            expect(value).toBe('0');
            expect(savedValue()).toBeNull();
        });

        it.each([
            ['the first', SERIAL, WIFI],
            ['the second', WIFI, SERIAL],
        ])('of two transports adb still lists, %s is dead: the other one is reached', async (_which, dead, alive) => {
            const hold = await heldOver([SERIAL, WIFI], dead);
            answersAt.delete(dead);
            hold.release();
            expect(await stayAwake.drain(120_000)).toEqual([]);

            await poll();
            await poll();
            expect(value).toBe('0');
            expect(savedValue()).toBeNull();

            // Done over one of them, so the other has nothing left to do.
            const commands = settingsCommands.length;
            expect(settingsCommands.at(-1)).toBe(`${alive} ${RESTORE}`);
            await poll();
            await poll();
            expect(settingsCommands).toHaveLength(commands);
        });

        it('a phone with nothing saved costs no command', async () => {
            connected = [{ serial: SERIAL, state: 'device' }];
            await center.init();
            await center.getDevice(SERIAL)!.whenSighted(120_000);
            for (let i = 0; i < 5; i++) await poll();
            expect(settingsCommands).toEqual([]);
        });

        it('a restore that hangs holds up no poll, and no second one is queued behind it', async () => {
            const hold = await heldOver([SERIAL], SERIAL);
            answersAt.delete(SERIAL);
            hold.release();
            expect(await stayAwake.drain(120_000)).toEqual([]);
            let fail!: (err: Error) => void;
            onSettings = () => new Promise((_resolve, reject) => (fail = reject));
            settingsCommands.length = 0;

            // Each poll resolves although the restore has not been answered.
            for (let i = 0; i < 5; i++) await center.refreshNow();
            expect(settingsCommands).toEqual([`${SERIAL} ${RESTORE}`]);

            // It fails, so any step queued behind it would now try in turn.
            onSettings = async () => '0\n';
            fail(new Error('adb timed out'));
            expect(await stayAwake.drain(120_000)).toEqual([]);
            expect(settingsCommands).toHaveLength(1);
            expect(savedValue()).toBe('0');

            await poll();
            expect(settingsCommands).toHaveLength(2);
            expect(savedValue()).toBeNull();
        });

        it('a live session is not disturbed', async () => {
            const hold = await heldOver([SERIAL], SERIAL);
            const commands = settingsCommands.length;
            for (let i = 0; i < 5; i++) await poll();
            expect(settingsCommands).toHaveLength(commands);
            expect(value).toBe('7');
            hold.release();
            await poll();
            expect(value).toBe('0');
        });

        it('waits while adb is being stopped, and goes on once the server carries on', async () => {
            const hold = await heldOver([SERIAL], SERIAL);
            answersAt.delete(SERIAL);
            hold.release();
            expect(await stayAwake.drain(120_000)).toEqual([]);
            answersAt.add(SERIAL);
            const commands = settingsCommands.length;

            liveStreams.closeAllForShutdown();
            try {
                for (let i = 0; i < 3; i++) await poll();
                // A phone coming online in that window must not start one either.
                connected = [];
                await poll();
                connected = [{ serial: SERIAL, state: 'device' }];
                await poll();
                await center.getDevice(SERIAL)!.whenSighted(120_000);
                await poll();
                expect(settingsCommands).toHaveLength(commands);
                expect(savedValue()).toBe('0');
            } finally {
                liveStreams.cancelStop();
            }

            await poll();
            expect(value).toBe('0');
            expect(savedValue()).toBeNull();
        });
    });

    it('leaves a phone alone that a live session is keeping awake', async () => {
        onSettings = async (_address, cmd) => (cmd === ON ? '' : '0\n');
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
