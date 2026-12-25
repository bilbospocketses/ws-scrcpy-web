import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The server has to stop cleanly: its own timers end with it, and adb, once
 * stopped, stays stopped. Two starts of the device tracker used to arm two poll
 * timers of which the stop cleared one; the other kept the process alive until
 * the exit watchdog, and its next poll started adb again.
 *
 * Everything here is real down to the adb processes, which are faked where they
 * are spawned: a client that finds no server starts one, as adb's does.
 */
const h = vi.hoisted(() => ({
    /** Every adb process, by its arguments. */
    ran: [] as string[],
    serverUp: false,
    /** When set, an `adb devices` that has started waits for it before it reaches the server. */
    holdDevices: undefined as Promise<void> | undefined,
    /** When set, `adb start-server` has its server up only after it. */
    holdStart: undefined as Promise<void> | undefined,
    /** The processes that were killed, by their arguments. */
    kills: [] as string[],
    /** When true, a kill does nothing. */
    unkillable: false,
    /** How long after a kill the process ends. */
    exitTakesMs: 0,
    /** When set, a file download waits for it before it reaches the server. */
    holdDownload: undefined as Promise<void> | undefined,
    /** When set, a delete on the device goes on until it. */
    holdDelete: undefined as Promise<void> | undefined,
    /** Every adb process, as `run`, `kill` and `exit`, in the order it happened. */
    timeline: [] as string[],
    devices: '',
    failDevices: false,
}));

vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    const { promisify } = await import('util');
    /** What the process does, up to its end; one that was killed gets no further than where it was. */
    const run = async (
        args: readonly string[],
        killed: Promise<never>,
    ): Promise<{ stdout: string; stderr: string }> => {
        const command = args.join(' ');
        h.ran.push(command);
        if (command === 'kill-server') {
            await new Promise((resolve) => setImmediate(resolve));
            if (!h.serverUp) throw Object.assign(new Error('cannot connect to daemon'), { code: 1 });
            h.serverUp = false;
            return { stdout: '', stderr: '' };
        }
        if (command === 'start-server') await Promise.race([h.holdStart, killed]);
        if (args[2] === 'exec-out') await Promise.race([h.holdDownload, killed]);
        if (args[2] === 'shell' && args[3]?.includes('rm -rf')) await Promise.race([h.holdDelete, killed]);
        if (command === 'devices') {
            await Promise.race([h.holdDevices, killed]);
            if (h.failDevices) throw Object.assign(new Error('adb: protocol fault'), { code: 1 });
        }
        h.serverUp = true;
        // What a download asks first: the size of the file and its blocks.
        if (args[2] === 'shell' && args[3]?.includes("stat -L -c '%s %b'")) return { stdout: '7 8\n', stderr: '' };
        return { stdout: command === 'devices' ? `List of devices attached\n${h.devices}` : '', stderr: '' };
    };
    /** An adb process that can be killed, and its end, as `ChildProcess` reports both. */
    const start = (args: readonly string[]) => {
        /** The adb command, without the device it is for. */
        const name = args[0] === '-s' ? args[2]! : args[0]!;
        let die!: (err: Error) => void;
        const killed = new Promise<never>((_resolve, reject) => (die = reject));
        killed.catch(() => {});
        const child = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
            pid: 4711,
            unref() {},
            kill: () => {
                h.kills.push(args.join(' '));
                h.timeline.push(`kill ${name}`);
                if (h.unkillable) return false;
                const end = () => die(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' }));
                if (h.exitTakesMs > 0) setTimeout(end, h.exitTakesMs);
                else end();
                return true;
            },
        });
        h.timeline.push(`run ${name}`);
        const ended = run(args, killed);
        ended.then(
            () => {
                h.timeline.push(`exit ${name}`);
                child.emit('exit', 0, null);
            },
            (err: { code?: number; signal?: string }) => {
                h.timeline.push(`exit ${name}`);
                child.emit('exit', err.code ?? null, err.signal ?? null);
            },
        );
        return { child, ended };
    };
    const execFile = Object.assign(
        () => {
            throw new Error('only the promisified execFile is used');
        },
        {
            [promisify.custom]: (_file: string, args: readonly string[]) => {
                const { child, ended } = start(args);
                return Object.assign(ended, { child });
            },
        },
    );
    const spawn = (_file: string, args: readonly string[]) => start(args).child;
    return { ...actual, default: { ...actual, execFile, spawn }, execFile, spawn };
});

import { SHELL_FAILED } from '../../common/ShellCloseCode';
import { waitFor } from '../../testSupport/waitFor';
import { AdbClient } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import { DeviceDiscoveryApi } from '../api/DeviceDiscoveryApi';
import { _resetPendingLabelsForTest } from '../api/pendingLabels';
import { Config } from '../Config';
import { EnvName } from '../EnvName';
import { RemoteShell } from '../goog-device/mw/RemoteShell';
import { ControlCenter } from '../goog-device/services/ControlCenter';
import { Logger } from '../Logger';
import { liveStreams } from '../liveStreams';
import * as NodePtyResolver from '../NodePtyResolver';
import { runGracefulShutdown } from '../shutdownHelpers';
import { makeReqRes } from './helpers/httpMock';

const env = { CONFIG: process.env[EnvName.CONFIG_PATH], DEPS: process.env['DEPS_PATH'] };
let dir: string;
let adbPath: string;
let center: ControlCenter;

const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Hold every `adb devices` that starts from now on; call the result to let them go. */
function holdDevices(): () => void {
    let release!: () => void;
    h.holdDevices = new Promise((resolve) => (release = resolve));
    return () => {
        h.holdDevices = undefined;
        release();
    };
}

/** What index.ts does on SIGTERM. */
async function shutDown(): Promise<void> {
    await runGracefulShutdown({
        log: { info() {}, warn() {} },
        adbPath,
        killAdbServer: () => new AdbClient(adbPath).killServer(),
        reapStrayAdb: async () => 0,
        services: [center],
        backupStore() {},
        platform: 'linux',
    });
}

beforeEach(() => {
    h.ran.length = 0;
    h.serverUp = false;
    h.holdDevices = undefined;
    h.holdStart = undefined;
    h.kills.length = 0;
    h.unkillable = false;
    h.exitTakesMs = 0;
    h.holdDownload = undefined;
    h.holdDelete = undefined;
    h.timeline.length = 0;
    h.devices = '';
    h.failDevices = false;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cleanstop-'));
    adbPath = path.join(dir, 'adb');
    fs.writeFileSync(adbPath, '');
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ webPort: 8000, adbPath }));
    process.env[EnvName.CONFIG_PATH] = path.join(dir, 'config.json');
    process.env['DEPS_PATH'] = path.join(dir, 'deps');
    Config._resetForTest();
    AdbDaemonManager._resetForTest();
    (ControlCenter as unknown as { instance: ControlCenter | undefined }).instance = undefined;
    center = ControlCenter.getInstance();
});

afterEach(async () => {
    center.release();
    vi.useRealTimers();
    await flush();
    liveStreams.cancelStop();
    AdbDaemonManager._resetForTest();
    _resetPendingLabelsForTest();
    vi.restoreAllMocks();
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

describe('ControlCenter: one start, and a stop that ends it', () => {
    it('three callers at once share one start and one poll timer', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const answer = holdDevices();
        const starts = [center.init(), center.init(), center.init()];
        await flush();
        answer();
        await Promise.all(starts);

        expect(h.ran.filter((c) => c === 'devices')).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(1);
        center.release();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('a start that failed can be tried again', async () => {
        const arm = vi.spyOn(globalThis, 'setInterval').mockImplementationOnce(() => {
            throw new Error('no timer');
        });
        await expect(Promise.all([center.init(), center.init()])).rejects.toThrow('no timer');

        h.devices = 'PHONE1\tdevice\n';
        await center.init();
        expect(center.getDevice('PHONE1')).toBeDefined();
        expect(arm).toHaveBeenCalledTimes(2);
    });

    it('a device list that cannot be read does not fail the start: the poll goes on trying', async () => {
        h.failDevices = true;
        await center.init();
        h.failDevices = false;
        h.devices = 'PHONE1\tdevice\n';
        await center.refreshNow();
        expect(center.getDevice('PHONE1')).toBeDefined();
    });

    it('released while it starts: no timer, no device, and a later start works', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        h.devices = 'PHONE1\tdevice\n';
        const answer = holdDevices();
        const start = center.init();
        await flush();

        center.release();
        answer();
        await start;
        expect(vi.getTimerCount()).toBe(0);
        expect(center.getDevice('PHONE1')).toBeUndefined();

        await center.init();
        expect(vi.getTimerCount()).toBe(1);
        expect(center.getDevice('PHONE1')).toBeDefined();
    });

    it('started again while the released start is still waiting: the old one changes nothing', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const answer = holdDevices();
        const first = center.init();
        await flush();
        center.release();
        const second = center.init();
        await flush();
        answer();
        await Promise.all([first, second]);
        expect(vi.getTimerCount()).toBe(1);
        center.release();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('released while a poll runs: the poll adds no device', async () => {
        await center.init();
        h.devices = 'PHONE1\tdevice\n';
        const answer = holdDevices();
        const poll = center.refreshNow();
        await flush();
        center.release();
        answer();
        await poll;
        expect(center.getDevice('PHONE1')).toBeUndefined();
    });

    it('releases its devices: a retry of a device read does not outlive the stop', async () => {
        // A phone with no network address is asked again for up to three minutes.
        h.devices = 'PHONE1\tdevice\n';
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        await center.init();
        await flush();
        expect(vi.getTimerCount()).toBeGreaterThan(1);

        center.release();
        await flush();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('adb stays stopped after a graceful shutdown', () => {
    const afterKill = () => h.ran.slice(h.ran.lastIndexOf('kill-server') + 1);

    it('a poll after the stop does not start it again', async () => {
        await center.init();
        await shutDown();
        expect(h.serverUp).toBe(false);

        await (center as unknown as { pollDevices(): Promise<void> }).pollDevices();
        await flush();

        expect(afterKill()).toEqual([]);
        expect(h.serverUp).toBe(false);
    });

    it('any other call after the stop is refused at once, with an error that says why', async () => {
        await center.init();
        await shutDown();
        const adb = new AdbClient(adbPath);

        await expect(adb.shell('PHONE1', 'getprop')).rejects.toThrow(/adb is stopped/);
        await expect(adb.push('PHONE1', '/a', '/b')).rejects.toThrow(/adb is stopped/);
        await expect(adb.startServer()).rejects.toThrow(/adb is stopped/);
        expect(() => adb.shellSpawn('PHONE1', 'getprop')).toThrow(/adb is stopped/);
        expect(afterKill()).toEqual([]);
    });

    it('a client that was just starting when adb was stopped, and started it again, is dealt with', async () => {
        await center.init();
        // Spawned, but not yet at the server when that goes away.
        const answer = holdDevices();
        const poll = center.refreshNow();
        await flush();
        const stopping = shutDown();
        await waitFor(() => expect(h.ran.filter((c) => c === 'kill-server')).toHaveLength(1));
        await flush();
        answer();
        await poll;
        await stopping;

        expect(h.serverUp).toBe(false);
        expect(h.ran.filter((c) => c === 'kill-server')).toHaveLength(2);
    });

    it('a server that was only just being started is stopped too', async () => {
        let started!: () => void;
        h.holdStart = new Promise((resolve) => (started = resolve));
        const call = new AdbClient(adbPath).devices().catch((err: Error) => err.message);
        await waitFor(() => expect(h.ran).toEqual(['start-server']));

        const stopping = shutDown();
        await waitFor(() => expect(h.ran).toContain('kill-server'));
        await flush();
        started();
        await stopping;

        expect(h.serverUp).toBe(false);
        expect(await call).toMatch(/adb is stopped/);
    });

    it('a client that hangs holds the stop up for a second at most', async () => {
        await center.init();
        const answer = holdDevices();
        const poll = center.refreshNow();
        await flush();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let stopped = false;
        const stopping = shutDown().then(() => (stopped = true));
        await flush();
        await vi.advanceTimersByTimeAsync(999);
        await flush();
        expect(stopped).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await flush();
        expect(stopped).toBe(true);
        await stopping;
        // It would have reached the server only now, and started a new one.
        answer();
        await poll;
        await flush();
        expect(h.serverUp).toBe(false);
        expect(h.kills).toEqual(['devices']);
    });

    /** Run `stop` to its end on a clock that moves only here. */
    async function throughTheWait(stop: () => Promise<void>): Promise<void> {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let stopped = false;
        const stopping = stop().then(() => (stopped = true));
        while (!stopped) {
            await flush();
            await vi.advanceTimersByTimeAsync(100);
        }
        await stopping;
        vi.useRealTimers();
    }

    it('a server start that takes longer than that second does not outlive the stop', async () => {
        let started!: () => void;
        h.holdStart = new Promise((resolve) => (started = resolve));
        const call = new AdbClient(adbPath).devices().catch((err: Error) => err.message);
        await waitFor(() => expect(h.ran).toEqual(['start-server']));

        await throughTheWait(shutDown);
        started();
        await flush();

        expect(h.serverUp).toBe(false);
        expect(h.kills).toEqual(['start-server']);
        expect(await call).toBeTypeOf('string');
    });

    /**
     * A terminal opened as a browser opens one, on node-pty's side of `adb shell`:
     * it reaches adb when `connect` is called, unless it has ended.
     */
    function openTerminal() {
        let ended = false;
        const listeners: ((event: { exitCode: number }) => void)[] = [];
        const exit = () => {
            if (ended) return;
            ended = true;
            for (const listener of listeners) listener({ exitCode: 1 });
        };
        const kill = vi.fn(exit);
        const connect = () => {
            if (!ended) h.serverUp = true;
        };
        const onExit = (listener: (typeof listeners)[0]) => listeners.push(listener);
        const term = { pid: 4712, onData() {}, onExit, kill };
        vi.spyOn(NodePtyResolver, 'getNodePty').mockReturnValue({
            available: true,
            pty: { spawn: () => term },
        } as never);
        const ws = Object.assign(new EventEmitter(), {
            addEventListener(type: string, listener: (event: unknown) => void) {
                ws.on(type, listener);
            },
            close: vi.fn(),
        });
        new RemoteShell(ws as never);
        ws.emit('message', {
            data: JSON.stringify({ id: 1, type: 'shell', data: { type: 'start', udid: 'PHONE1' } }),
        });
        return { ws, kill, exit, connect };
    }

    it('a terminal that has ended is not killed when its window closes', async () => {
        const { ws, kill, exit } = openTerminal();
        exit();
        expect(ws.close).toHaveBeenCalledWith(4500, expect.stringContaining('exited with code: 1'));
        const killsAtExit = kill.mock.calls.length;

        ws.emit('close', {});

        // By now its process number may belong to another process.
        expect(kill).toHaveBeenCalledTimes(killsAtExit);
    });

    it('a terminal that is still open is killed when its window closes', async () => {
        const { ws, kill } = openTerminal();
        ws.emit('close', {});
        expect(kill).toHaveBeenCalledTimes(1);
    });

    it('a terminal opened after an adb update, before anything else ran adb, is stopped with its server', async () => {
        await center.init();
        const updateIsOver = AdbDaemonManager.keepStopped();
        await new AdbClient(adbPath).killServer();
        updateIsOver();
        const { connect, kill } = openTerminal();
        connect();
        expect(h.serverUp).toBe(true);

        await throughTheWait(shutDown);

        expect(h.serverUp).toBe(false);
        expect(kill).toHaveBeenCalled();
    });

    it('a shutdown during the stop of an adb update does not end before the late client is dealt with', async () => {
        await center.init();
        const answer = holdDevices();
        const poll = center.refreshNow();
        await flush();
        AdbDaemonManager.keepStopped();
        const updateStops = new AdbClient(adbPath).killServer();
        await flush();
        h.timeline.length = 0;

        // index.ts exits the process as soon as this is done.
        await throughTheWait(shutDown);
        const atExit = [...h.timeline];
        answer();
        await poll;
        await updateStops;
        await flush();

        expect(h.serverUp).toBe(false);
        expect(atExit).toContain('exit devices');
        expect(atExit.lastIndexOf('run kill-server')).toBeGreaterThan(atExit.indexOf('exit devices'));
    });

    it('the last kill comes after the exit of a late download, however long that takes after its kill', async () => {
        await center.init();
        h.holdDownload = new Promise(() => {});
        h.exitTakesMs = 200;
        const channel = { send: vi.fn(), close: vi.fn() };
        const { AdbUtils } = await import('../goog-device/AdbUtils');
        h.timeline.length = 0;
        const download = AdbUtils.pipePullFileToStream('PHONE1', '/sdcard/a.txt', channel as never);
        await waitFor(() => expect(h.timeline).toContain('run exec-out'));

        await throughTheWait(shutDown);
        await download;

        expect(h.timeline.filter((event) => event !== 'exit kill-server')).toEqual([
            'run shell',
            'exit shell',
            'run exec-out',
            'run kill-server',
            'kill exec-out',
            'exit exec-out',
            'run kill-server',
        ]);
        // The browser is told why, and is never told that the file is done.
        const sent = channel.send.mock.calls.map(([frame]) => String(frame));
        expect(sent).toEqual([expect.stringMatching(/^FAIL.*adb is stopped/s)]);
        expect(channel.close).toHaveBeenCalled();
    });

    it('a terminal that reaches adb later than that second does not start it again', async () => {
        await center.init();
        const { connect, kill } = openTerminal();

        await throughTheWait(shutDown);
        connect();

        expect(h.serverUp).toBe(false);
        expect(kill).toHaveBeenCalled();
    });

    it('a client that does not end even when killed is reported, and holds the stop up no longer', async () => {
        await center.init();
        const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
        const answer = holdDevices();
        const poll = center.refreshNow();
        await flush();
        h.unkillable = true;

        // One second for it to end by itself, one for its exit after the kill.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let stopped = false;
        const stopping = shutDown().then(() => (stopped = true));
        await flush();
        await vi.advanceTimersByTimeAsync(1999);
        await flush();
        expect(stopped).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await flush();
        expect(stopped).toBe(true);
        await stopping;
        vi.useRealTimers();

        expect(h.kills).toEqual(['devices']);
        expect(h.ran.filter((c) => c === 'kill-server')).toHaveLength(2);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(String(logged.mock.calls[0]![0])).toMatch(/still running after the kill.*4711/);
        answer();
        await poll;
    });

    it('a client that ends by itself in time is not killed', async () => {
        await center.init();
        const answer = holdDevices();
        const poll = center.refreshNow();
        await flush();
        const stopping = shutDown();
        await waitFor(() => expect(h.ran).toContain('kill-server'));
        answer();
        await poll;
        await stopping;
        expect(h.kills).toEqual([]);
        expect(h.serverUp).toBe(false);
    });

    it('the restores and everything else before the stop still have adb', async () => {
        await center.init();
        let atClose: boolean | undefined;
        const stream = {
            closeForShutdown: () => {
                atClose = AdbDaemonManager.isKeptStopped();
            },
        };
        liveStreams.add(stream);
        await shutDown();
        expect(atClose).toBe(false);
        expect(AdbDaemonManager.isKeptStopped()).toBe(true);
    });

    it('an update that ends does not let adb start under a shutdown that began meanwhile', async () => {
        await center.init();
        const updateIsOver = AdbDaemonManager.keepStopped();
        await shutDown();
        updateIsOver();
        await expect(new AdbClient(adbPath).devices()).rejects.toThrow(/adb is stopped/);
    });

    it('once an update is over, adb can be started again', async () => {
        await center.init();
        const updateIsOver = AdbDaemonManager.keepStopped();
        await new AdbClient(adbPath).killServer();
        expect(h.serverUp).toBe(false);
        updateIsOver();
        h.devices = 'PHONE1\tdevice\n';
        await center.refreshNow();
        expect(center.getDevice('PHONE1')).toBeDefined();
        expect(afterKill()[0]).toBe('start-server');
    });

    it('a file download from a phone, which runs adb by itself, is refused too', async () => {
        await center.init();
        await shutDown();
        const sent: string[] = [];
        const channel = { send: (data: Buffer) => sent.push(data.toString('utf8')), close: vi.fn() };
        const { AdbUtils } = await import('../goog-device/AdbUtils');
        await AdbUtils.pipePullFileToStream('PHONE1', '/sdcard/a.txt', channel as never);
        expect(sent.join('')).toContain('adb is stopped');
        expect(channel.close).toHaveBeenCalled();
        expect(afterKill()).toEqual([]);
    });

    it('a delete it cuts off is not confirmed, and one it does not let start says why', async () => {
        await center.init();
        h.holdDelete = new Promise(() => {});
        const { req, res, getStatus, getJson } = makeReqRes('POST', '/api/devices/files/delete', {
            udid: 'PHONE1',
            paths: ['/sdcard/many', '/sdcard/next'],
        });
        const answered = new DeviceDiscoveryApi().handle(req, res);
        await waitFor(() => expect(h.timeline).toContain('run shell'));

        await throughTheWait(shutDown);
        await answered;

        expect(h.kills).toEqual([expect.stringContaining('many')]);
        expect(getStatus()).toBe(207);
        expect(getJson()).toEqual({
            success: false,
            errors: [
                { path: '/sdcard/many', error: 'the device gave no answer; part of it may be deleted', unsure: true },
                {
                    path: '/sdcard/next',
                    error: 'adb is stopped while the server shuts down or an update replaces files',
                },
            ],
        });
    });

    it('a terminal, which runs adb by itself, is refused too, and its window is told', async () => {
        await center.init();
        await shutDown();
        const spawn = vi.fn();
        vi.spyOn(NodePtyResolver, 'getNodePty').mockReturnValue({ available: true, pty: { spawn } } as never);
        const ws = Object.assign(new EventEmitter(), {
            addEventListener(type: string, listener: () => void) {
                ws.on(type, listener);
            },
            close: vi.fn(),
        });
        const shell = new RemoteShell(ws as never);
        expect(() => shell.createTerminal({ udid: 'PHONE1' } as never)).toThrow(/adb is stopped/);
        expect(spawn).not.toHaveBeenCalled();
        // The window shows the reason as it is, so it holds neither the command nor a path of this server.
        expect(ws.close.mock.calls).toEqual([
            [SHELL_FAILED, 'adb is stopped while the server shuts down or an update replaces files'],
        ]);
    });

    it('a start still waiting for the adb binary ends with the stop', async () => {
        fs.rmSync(adbPath);
        const started = new AdbClient(adbPath).devices();
        const outcome = started.then(
            () => 'started',
            (err: Error) => err.message,
        );
        await flush();
        await shutDown();
        expect(await outcome).toMatch(/adb is stopped/);
        expect(h.ran).not.toContain('start-server');
    });
});
