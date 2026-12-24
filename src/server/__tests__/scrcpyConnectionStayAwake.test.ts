import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';
import { CODEC_ID } from '../../common/ScrcpyCodec';

/**
 * #1020 through the real ScrcpyConnection: the app, not scrcpy-server, turns
 * `stay_on_while_plugged_in` on while a session that asked for it is open, and
 * puts the phone's own value back when the last such session ends.
 *
 * The fake adb is a phone: one stored setting, reachable at any address. It
 * also does what scrcpy-server's CleanUp does when it is given
 * `stay_awake=true` (set 7, put the old value back when its session ends),
 * which is what undid the setting for a second viewer.
 */

const h = vi.hoisted(() => ({
    /** What `settings get` answers; 'null' is Android's word for unset. */
    value: '0',
    store: new Map<string, unknown>(),
    /** Every `settings` command, as `<address> <command>`. */
    settings: [] as string[],
    launches: [] as string[],
    infos: [] as string[],
    /** What the phone answers when it is asked for its serial. */
    serial: '',
    /** How often it was asked, and when set, what the answer waits for. */
    serialLookups: 0,
    holdSerial: undefined as Promise<void> | undefined,
    /** When set, `settings get` waits for it. */
    holdGet: undefined as Promise<void> | undefined,
    /** When true, writing the setting never answers: the device is unreachable. */
    hangWrites: false,
}));

vi.mock('../AdbClient', () => ({
    AdbClient: class {
        async shell(serial: string, cmd: string): Promise<string> {
            if (cmd === 'getprop ro.serialno') {
                h.serialLookups++;
                await h.holdSerial;
                return h.serial;
            }
            if (cmd.startsWith('getprop')) return '34';
            if (!cmd.startsWith('settings ')) return '';
            h.settings.push(`${serial} ${cmd}`);
            if (cmd.startsWith('settings get')) {
                await h.holdGet;
                return h.value;
            }
            if (h.hangWrites) return new Promise(() => {});
            // An adb round trip, not an instant: work that does not wait for it runs first.
            await new Promise((resolve) => setImmediate(resolve));
            h.value = cmd.startsWith('settings delete') ? 'null' : cmd.split(' ').pop()!;
            return '';
        }
        reverse = async () => {};
        removeReverse = async () => {};
        removeForward = async () => {};
        shellSpawn(_serial: string, cmd: string) {
            h.launches.push(cmd);
            const before = h.value;
            const owned = cmd.includes('stay_awake=true');
            if (owned) h.value = '7';
            const child = Object.assign(new EventEmitter(), {
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                killed: false,
                kill() {
                    child.killed = true;
                    if (owned && before !== '7' && before !== 'null') h.value = before;
                    return true;
                },
            });
            return child;
        }
    },
}));

vi.mock('../ensureScrcpyServerPushed', () => ({ ensureScrcpyServerPushed: async () => {} }));

vi.mock('../Config', () => ({
    Config: {
        getInstance: () => ({
            adbPath: 'adb',
            dependenciesPath: '/deps',
            db: {
                appSettings: {
                    get: (key: string) => h.store.get(key),
                    set: (key: string, value: unknown) => void h.store.set(key, value),
                    getAll: () => Object.fromEntries(h.store),
                },
            },
        }),
    },
}));

vi.mock('../goog-device/services/ControlCenter', () => ({
    ControlCenter: { hasInstance: () => false },
}));

vi.mock('../scrcpyServerVersion', () => ({ getInstalledScrcpyServerVersion: () => '5.0' }));

vi.mock('../Logger', () => {
    const line = (...args: unknown[]) => void h.infos.push(args.map(String).join(' '));
    const logger = { info: line, warn: line, error: line, debug() {} };
    return { Logger: { for: () => logger } };
});

import { waitFor } from '../../testSupport/waitFor';
import { _resetPendingLabelsForTest, applyPendingLabels } from '../api/pendingLabels';
import { liveStreams } from '../liveStreams';
import { ScrcpyConnection } from '../ScrcpyConnection';
import { runGracefulShutdown } from '../shutdownHelpers';
import { audioOffMetadata, FakeDeviceSocket, FakeWs, videoMetadata } from './helpers/fakeStreamSession';

type Steps = { createTcpServer(): Promise<unknown>; acceptSockets(): Promise<unknown[]> };
const steps = ScrcpyConnection.prototype as unknown as Steps;

const opened: { connection: ScrcpyConnection; ws: FakeWs }[] = [];
let udidCount = 0;
/** A device no other test has used: the manager lives as long as the server does. */
let udid: string;

/** A viewer's session, open and streaming unless `started` is false. */
async function view(options: { stayAwake: boolean; address?: string; started?: boolean }) {
    const ws = new FakeWs();
    const query = `action=stream&udid=${options.address ?? udid}${options.stayAwake ? '&stayAwake=true' : ''}`;
    const ready = () => h.infos.filter((line) => line.startsWith('Session ready')).length;
    const before = ready();
    const connection = ScrcpyConnection.processRequest(ws as never, {
        action: ACTION.STREAM_SCRCPY,
        url: new URL(`http://localhost/?${query}`),
        request: {} as never,
    })!;
    opened.push({ connection, ws });
    if (options.started !== false) await waitFor(() => expect(ready()).toBe(before + 1));
    return ws;
}

const saved = () => [...h.store.values()].filter((value) => value !== null);
const writes = () => h.settings.filter((line) => !line.includes(' settings get '));

beforeEach(() => {
    h.value = '0';
    h.store.clear();
    h.settings.length = 0;
    h.launches.length = 0;
    h.infos.length = 0;
    h.holdGet = undefined;
    h.hangWrites = false;
    udid = `phone-${++udidCount}`;
    h.serial = udid;
    h.serialLookups = 0;
    h.holdSerial = undefined;
    vi.spyOn(steps, 'createTcpServer').mockResolvedValue({ server: { close() {} }, port: 1 });
    vi.spyOn(steps, 'acceptSockets').mockImplementation(async () => {
        const video = new FakeDeviceSocket();
        const audio = new FakeDeviceSocket();
        video.feed(videoMetadata(CODEC_ID.H264));
        audio.feed(audioOffMetadata());
        return [video, audio, new FakeDeviceSocket()];
    });
});

afterEach(() => {
    for (const { connection } of opened.splice(0)) connection.release();
    liveStreams.cancelStop();
    _resetPendingLabelsForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('ScrcpyConnection: stay awake', () => {
    it('the app sets it for the session and puts the old value back, and scrcpy-server is never asked to', async () => {
        const ws = await view({ stayAwake: true });
        await waitFor(() => expect(h.value).toBe('7'));
        expect(saved()).toEqual(['0']);
        expect(h.launches).toHaveLength(1);
        expect(h.launches[0]).not.toContain('stay_awake');

        ws.browserLeaves();

        await waitFor(() => expect(saved()).toEqual([]));
        expect(h.value).toBe('0');
    });

    it('a session without the option leaves the setting alone while another session holds it', async () => {
        const holder = await view({ stayAwake: true });
        await waitFor(() => expect(h.value).toBe('7'));

        const plain = await view({ stayAwake: false });
        plain.browserLeaves();
        // A third session's start is a full round after the plain one ended.
        await view({ stayAwake: false });
        expect(h.value).toBe('7');
        expect(saved()).toEqual(['0']);

        holder.browserLeaves();
        await waitFor(() => expect(saved()).toEqual([]));
        expect(h.value).toBe('0');
    });

    it('two sessions that both asked: the first to leave does not let the phone sleep', async () => {
        const first = await view({ stayAwake: true });
        await waitFor(() => expect(h.value).toBe('7'));
        const second = await view({ stayAwake: true });

        first.browserLeaves();
        await view({ stayAwake: false });
        expect(h.value).toBe('7');

        second.browserLeaves();
        await waitFor(() => expect(saved()).toEqual([]));
        expect(h.value).toBe('0');
    });

    it('one phone over USB and Wi-Fi is one phone: the second address neither saves 7 nor restores early', async () => {
        // The tracker read the same serial on both transports.
        const wifi = `10.0.0.${udidCount}:5555`;
        applyPendingLabels({} as never, udid, udid);
        applyPendingLabels({} as never, wifi, udid);
        const usb = await view({ stayAwake: true });
        await waitFor(() => expect(h.value).toBe('7'));
        const overWifi = await view({ stayAwake: true, address: wifi });

        usb.browserLeaves();
        await view({ stayAwake: false });
        expect(h.value).toBe('7');
        expect(saved()).toEqual(['0']);

        overWifi.browserLeaves();
        await waitFor(() => expect(saved()).toEqual([]));
        expect(h.value).toBe('0');
        // The serial is the key; the command still goes to a connected address.
        expect(h.settings.at(-1)).toBe(`${wifi} settings put global stay_on_while_plugged_in 0`);
    });

    it('the picture does not wait for it', async () => {
        let answer!: () => void;
        h.holdGet = new Promise((resolve) => (answer = resolve));
        await view({ stayAwake: true });
        expect(h.launches).toHaveLength(1);
        expect(h.value).toBe('0');

        answer();
        await waitFor(() => expect(h.value).toBe('7'));
    });

    it('a browser that leaves while the setting is being read releases it, once', async () => {
        let answer!: () => void;
        h.holdGet = new Promise((resolve) => (answer = resolve));
        const ws = await view({ stayAwake: true, started: false });
        await waitFor(() => expect(h.settings.some((line) => line.includes('settings get'))).toBe(true));

        ws.browserLeaves();
        opened.at(-1)!.connection.release();
        answer();

        // Another session on the same phone runs after everything the first queued.
        h.holdGet = undefined;
        const next = await view({ stayAwake: true });
        await waitFor(() => expect(h.value).toBe('7'));
        expect(saved()).toEqual(['0']);
        next.browserLeaves();
        await waitFor(() => expect(saved()).toEqual([]));
        expect(h.value).toBe('0');
        // One round for the second session, and nothing left over from the first.
        expect(writes()).toEqual([
            `${udid} settings put global stay_on_while_plugged_in 7`,
            `${udid} settings put global stay_on_while_plugged_in 0`,
        ]);
    });
});

describe('graceful shutdown puts a held setting back', () => {
    function shutdown(order: string[]): Promise<void> {
        return runGracefulShutdown({
            log: { info() {}, warn: (message) => void order.push(message) },
            adbPath: 'adb',
            killAdbServer: async () => void order.push(`kill-server with ${h.value}`),
            reapStrayAdb: async () => 0,
            services: [],
            backupStore: () => void order.push('backup store'),
            platform: 'linux',
        });
    }

    it('before adb is stopped', async () => {
        await view({ stayAwake: true });
        await waitFor(() => expect(h.value).toBe('7'));
        const order: string[] = [];

        await shutdown(order);

        expect(order).toEqual(['kill-server with 0', 'backup store']);
        expect(saved()).toEqual([]);
    });

    it('while the phone is still being asked for its serial: nothing is changed afterwards', async () => {
        let answer!: () => void;
        h.holdSerial = new Promise((resolve) => (answer = resolve));
        await view({ stayAwake: true });
        await waitFor(() => expect(h.serialLookups).toBe(1));
        const order: string[] = [];

        await shutdown(order);
        expect(order).toEqual(['kill-server with 0', 'backup store']);

        answer();
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
        expect(h.settings).toEqual([]);
        expect(saved()).toEqual([]);
    });

    it('an unreachable phone does not hang it: the rest of the teardown runs and the value stays saved', async () => {
        await view({ stayAwake: true });
        await waitFor(() => expect(h.value).toBe('7'));
        h.hangWrites = true;
        const order: string[] = [];
        vi.useFakeTimers();

        const stopped = shutdown(order);
        await vi.runAllTimersAsync();
        await stopped;

        expect(order.at(0)).toContain(udid);
        expect(order.slice(1)).toEqual(['kill-server with 7', 'backup store']);
        expect(saved()).toEqual(['0']);
    });
});
