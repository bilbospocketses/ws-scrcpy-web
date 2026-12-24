import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';

/**
 * A silent stream has two very different causes: the device sends no sound
 * packets, or it sends them and the browser does not play them. The log named
 * only the audio codec, which is the same in both. These tests feed bytes to the
 * session's audio socket and read what the session logs about them.
 */

const h = vi.hoisted(() => ({ infos: [] as string[] }));

vi.mock('../AdbClient', () => ({
    AdbClient: class {
        removeReverse = () => Promise.resolve();
        removeForward = () => Promise.resolve();
    },
}));

vi.mock('../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb', dependenciesPath: '/deps' }) },
}));

vi.mock('../goog-device/services/ControlCenter', () => ({
    ControlCenter: { hasInstance: () => false },
}));

vi.mock('../scrcpyServerVersion', () => ({ getInstalledScrcpyServerVersion: () => '4.0' }));

vi.mock('../Logger', () => {
    const logger = {
        info: (...args: unknown[]) => h.infos.push(args.map(String).join(' ')),
        warn() {},
        error() {},
        debug() {},
    };
    return { Logger: { for: () => logger } };
});

import { liveStreams } from '../liveStreams';
import { ScrcpyConnection } from '../ScrcpyConnection';

class FakeWs extends EventEmitter {
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readyState = 1;
    public bufferedAmount = 0;
    public close = vi.fn();
    public send = vi.fn();
    public terminate = vi.fn();
    addEventListener(type: string, listener: (...args: unknown[]) => void): void {
        this.on(type, listener);
    }
}

class FakeSocket extends EventEmitter {
    public destroyed = false;
    destroy(): void {
        this.destroyed = true;
    }
    write(): boolean {
        return true;
    }
}

type Internals = {
    diagnostics: { start(): void };
    startForwarding(): void;
    videoSocket?: FakeSocket;
    audioSocket?: FakeSocket;
    controlSocket?: FakeSocket;
};

/** A media packet as scrcpy-server writes it: flags and pts, size, data. */
function wire(size: number, flags = 0n): Buffer {
    const header = Buffer.alloc(12);
    header.writeBigUInt64BE(flags | 1000n, 0);
    header.writeUInt32BE(size, 8);
    return Buffer.concat([header, Buffer.alloc(size, 1)]);
}
const CONFIG = 0x4000000000000000n;
const KEYFRAME = 0x2000000000000000n;

let ws: FakeWs;
let connection: ScrcpyConnection;
let audio: FakeSocket;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    h.infos.length = 0;
    ws = new FakeWs();
    vi.spyOn(ScrcpyConnection.prototype as unknown as { start(): Promise<void> }, 'start').mockReturnValue(
        new Promise<void>(() => {}),
    );
    connection = ScrcpyConnection.processRequest(ws as never, {
        action: ACTION.STREAM_SCRCPY,
        url: new URL('http://localhost/?action=stream&udid=device-1'),
        request: {} as never,
    })!;
    const internals = connection as unknown as Internals;
    internals.videoSocket = new FakeSocket();
    audio = new FakeSocket();
    internals.audioSocket = audio;
    internals.controlSocket = new FakeSocket();
    internals.startForwarding();
});

afterEach(() => {
    connection.release();
    liveStreams.cancelStop();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/** What start() does once its device probes have answered. */
const probesAnswered = () => (connection as unknown as Internals).diagnostics.start();
const passes = (ms: number) => vi.setSystemTime(Date.now() + ms);

const audioLines = () => h.infos.filter((line) => line.includes('audio'));

describe('ScrcpyConnection — what the log says about audio', () => {
    it('names the first audio config and packet, then counts the rest in one closing line', () => {
        probesAnswered();
        passes(200);
        audio.emit('data', wire(19, CONFIG));
        passes(20);
        for (let i = 0; i < 5; i++) audio.emit('data', wire(100, KEYFRAME));
        expect(audioLines()).toHaveLength(2);
        passes(4780);
        connection.release();

        expect(audioLines()).toEqual([
            'first audio CONFIG packet after 200ms (19 B)',
            'first audio packet after 220ms (100 B)',
            'device-1: audio summary after 5000ms: config=1 packets=5 total=519 B (first config 200ms, first packet 220ms)',
        ]);
    });

    it('says so when the device sent no audio at all', () => {
        probesAnswered();
        passes(3000);
        connection.release();

        expect(audioLines()).toEqual([
            'device-1: audio summary after 3000ms: config=0 packets=0 total=0 B (first config never, first packet never)',
        ]);
    });

    it('counts what the device sent even when the browser is too slow to be sent it', () => {
        ws.bufferedAmount = 64 * 1024 * 1024;
        audio.emit('data', wire(100));
        connection.release();

        expect(ws.send).not.toHaveBeenCalled();
        expect(audioLines().at(-1)).toContain('packets=1 total=100 B');
    });
});
