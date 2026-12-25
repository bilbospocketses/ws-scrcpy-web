import crypto from 'crypto';
import { EventEmitter } from 'events';
import net from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';
import { ACTION } from '../../common/Action';

/**
 * A silent stream has two very different causes: the device sends no sound
 * packets, or it sends them and the browser does not play them. The log named
 * only the audio codec, which is the same in both. These tests feed bytes to the
 * session's audio socket and read what the session logs about them.
 */

const h = vi.hoisted(() => ({ infos: [] as string[], warns: [] as string[] }));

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
        warn: (...args: unknown[]) => h.warns.push(args.map(String).join(' ')),
        error() {},
        debug() {},
    };
    return { Logger: { for: () => logger } };
});

import { waitFor } from '../../testSupport/waitFor';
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
    /** These sockets carry no bytes of their own; the rows emit 'data' themselves. */
    resume(): void {}
    destroy(): void {
        this.destroyed = true;
    }
    public written: number[][] = [];
    write(data: Uint8Array): boolean {
        this.written.push([...data]);
        return true;
    }
}

type Internals = {
    diagnostics: { start(): void };
    startForwarding(): void;
    requestKeyframeIfConfigMissing(attempt: number): void;
    videoCodec?: string;
    backlogTimer?: NodeJS.Timeout;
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
let video: FakeSocket;
let control: FakeSocket;

beforeEach(() => {
    vi.useFakeTimers({
        toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
        now: 1_800_000_000_000,
    });
    h.infos.length = 0;
    h.warns.length = 0;
    ws = new FakeWs();
    vi.spyOn(ScrcpyConnection.prototype as unknown as { start(): Promise<void> }, 'start').mockReturnValue(
        new Promise<void>(() => {}),
    );
    openSession(ws);
});

/** A session as a successful start() leaves it, on `socket`. */
function openSession(socket: unknown): void {
    connection = ScrcpyConnection.processRequest(socket as never, {
        action: ACTION.STREAM_SCRCPY,
        url: new URL('http://localhost/?action=stream&udid=device-1'),
        request: {} as never,
    })!;
    const internals = connection as unknown as Internals;
    video = new FakeSocket();
    internals.videoSocket = video;
    audio = new FakeSocket();
    internals.audioSocket = audio;
    control = new FakeSocket();
    internals.controlSocket = control;
    internals.startForwarding();
}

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
        // The line the guide's table (25.6) sends a reader to for this cause.
        expect(h.warns).toEqual([
            'device-1: the browser is not keeping up (67108864 bytes unsent); shedding video and audio until the backlog drains',
        ]);
    });
});

/**
 * The browser fell behind and then caught up. A video delta sent after a gap
 * decodes as garbage, so video waits for a keyframe, and the session has to ask
 * the device for one: by itself a device may not send one for a long time. The
 * request used to be made only when a VIDEO packet was the first to find the
 * backlog gone, and with sound on it is often an audio packet.
 */
describe('ScrcpyConnection — asks for a keyframe once a backlog has drained', () => {
    const FULL = 5 * 1024 * 1024;
    const RESET_VIDEO = [17];

    const sendVideo = (flags = 0n) => video.emit('data', wire(1000, flags));
    const sendAudio = () => audio.emit('data', wire(100));
    const drainedLines = () => h.infos.filter((line) => line.includes('backlog drained'));
    const sentChannels = () => ws.send.mock.calls.map(([msg]) => (msg as Buffer)[0]);

    beforeEach(() => {
        probesAnswered();
        sendVideo(CONFIG);
        sendVideo(KEYFRAME);
        ws.bufferedAmount = FULL;
        sendVideo();
        sendAudio();
        ws.send.mockClear();
        ws.bufferedAmount = 0;
    });

    it.each([
        ['an audio packet', () => sendAudio()],
        ['a video delta frame', () => sendVideo()],
        ['a video config packet', () => sendVideo(CONFIG)],
    ])('once, when %s is the first to find the backlog gone', (_name, first) => {
        first();
        sendAudio();
        sendVideo();
        sendVideo();

        expect(control.written).toEqual([RESET_VIDEO]);
        expect(drainedLines()).toEqual([
            'device-1: backlog drained after 0ms (shed 1 video and 1 audio packets, peak 5242880 bytes unsent); resuming at the next keyframe',
        ]);
        expect(h.warns).toHaveLength(1);

        // The keyframe that answers the request brings the picture back.
        sendVideo(CONFIG);
        ws.send.mockClear();
        sendVideo(KEYFRAME);
        sendVideo();
        expect(sentChannels()).toEqual([0, 0]);
        expect(control.written).toHaveLength(1);
        expect(h.infos.filter((line) => line.includes('video resumed at a keyframe'))).toHaveLength(1);
    });

    it('not when the keyframe is already there, and the drain is still logged', () => {
        sendVideo(KEYFRAME);
        sendVideo();

        expect(control.written).toEqual([]);
        expect(drainedLines()).toHaveLength(1);
        expect(sentChannels()).toEqual([0, 0]);
    });

    it('once, when audio finds the drain and the next video packet is a keyframe anyway', () => {
        sendAudio();
        sendVideo(KEYFRAME);
        sendVideo();
        // What the request then brings is ordinary video.
        sendVideo(CONFIG);
        sendVideo(KEYFRAME);

        expect(control.written).toEqual([RESET_VIDEO]);
        expect(sentChannels()).toEqual([1, 0, 0, 0, 0]);
    });

    it('again for a second backlog', () => {
        sendAudio();
        sendVideo(KEYFRAME);
        ws.bufferedAmount = FULL;
        sendVideo();
        ws.bufferedAmount = 0;
        sendAudio();

        expect(control.written).toEqual([RESET_VIDEO, RESET_VIDEO]);
        expect(drainedLines()).toHaveLength(2);
        expect(h.warns).toHaveLength(2);
    });

    it('not for a session released before the drain', () => {
        connection.release();
        sendAudio();
        sendVideo();

        expect(control.written).toEqual([]);
        expect(drainedLines()).toEqual([]);
    });

    it('says so once when there is no control socket to ask on', () => {
        control.destroyed = true;
        sendAudio();
        sendVideo();

        expect(control.written).toEqual([]);
        expect(h.infos.filter((line) => line.includes('no control socket'))).toHaveLength(1);
    });
});

describe('ScrcpyConnection — a backlog beside the other reasons to ask, or not to', () => {
    it('sound alone in the backlog: nothing is asked for and the next delta frame is sent', () => {
        ws.bufferedAmount = 5 * 1024 * 1024;
        audio.emit('data', wire(100));
        ws.bufferedAmount = 0;
        audio.emit('data', wire(100));
        ws.send.mockClear();
        video.emit('data', wire(1000));

        expect(control.written).toEqual([]);
        expect(ws.send).toHaveBeenCalledTimes(1);
        expect(h.infos.filter((line) => line.includes('backlog drained'))).toEqual([
            'device-1: backlog drained after 0ms (shed 0 video and 1 audio packets, peak 5242880 bytes unsent); no video was shed',
        ]);
    });

    it('the retry for a missing config keeps its own count, and ends with the config or the session', () => {
        const internals = connection as unknown as Internals;
        // From the stream's metadata: VP8 and VP9 have no config packet to miss.
        internals.videoCodec = 'h264';
        internals.requestKeyframeIfConfigMissing(1);
        expect(control.written).toHaveLength(1);

        // A backlog comes and goes between two attempts: one request of its own.
        ws.bufferedAmount = 5 * 1024 * 1024;
        video.emit('data', wire(1000));
        ws.bufferedAmount = 0;
        audio.emit('data', wire(100));
        expect(control.written).toHaveLength(2);

        vi.advanceTimersByTime(2000);
        expect(control.written).toHaveLength(3);
        connection.release();
        vi.advanceTimersByTime(60_000);
        expect(control.written).toHaveLength(3);
        expect(h.warns.filter((line) => line.includes('still no config packet'))).toEqual([]);
    });
});

/**
 * The backlog used to be looked at only when a packet arrived. With sound off and
 * nothing moving on the device no packet arrives, so nobody noticed that the
 * browser had caught up, and the page kept showing the picture from before the
 * frames that were dropped.
 */
describe('ScrcpyConnection — a backlog that ends while the device sends nothing', () => {
    const FULL = 5 * 1024 * 1024;
    const RESET_VIDEO = [17];
    /** Longer than the poll, whatever its interval, and shorter than the CLOSING watch's grace. */
    const A_WHILE = 1000;

    const sendVideo = (flags = 0n) => video.emit('data', wire(1000, flags));
    const sendAudio = () => audio.emit('data', wire(100));
    const drainedLines = () => h.infos.filter((line) => line.includes('backlog drained'));
    /** Timers besides those an idle session has. */
    const extraTimers = () => vi.getTimerCount() - idleTimers;
    let idleTimers = 0;

    beforeEach(() => {
        probesAnswered();
        sendVideo(CONFIG);
        sendVideo(KEYFRAME);
        idleTimers = vi.getTimerCount();
        ws.bufferedAmount = FULL;
    });

    it('is noticed without a packet: one line, one keyframe request, and the picture resumes', () => {
        sendVideo();
        expect(extraTimers()).toBe(1);
        ws.bufferedAmount = 0;
        vi.advanceTimersByTime(A_WHILE);

        expect(control.written).toEqual([RESET_VIDEO]);
        expect(drainedLines()).toEqual([
            'device-1: backlog drained after 250ms (shed 1 video and 0 audio packets, peak 5242880 bytes unsent); resuming at the next keyframe',
        ]);
        expect(extraTimers()).toBe(0);

        ws.send.mockClear();
        sendVideo(); // still a delta after a gap
        expect(ws.send).not.toHaveBeenCalled();
        sendVideo(CONFIG);
        sendVideo(KEYFRAME);
        expect(ws.send).toHaveBeenCalledTimes(2);
        expect(control.written).toHaveLength(1);
    });

    it('asks for nothing when only sound was dropped', () => {
        sendAudio();
        ws.bufferedAmount = 0;
        vi.advanceTimersByTime(A_WHILE);

        expect(control.written).toEqual([]);
        expect(drainedLines()).toHaveLength(1);
        expect(drainedLines()[0]).toContain('no video was shed');
        expect(extraTimers()).toBe(0);
        ws.send.mockClear();
        sendVideo();
        expect(ws.send).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a video packet', () => sendVideo()],
        ['an audio packet', () => sendAudio()],
    ])('is handled once when %s and the timer both find it gone, in either order', (_name, send) => {
        sendVideo();
        ws.bufferedAmount = 0;
        send();
        expect(extraTimers()).toBe(0);
        vi.advanceTimersByTime(A_WHILE);
        expect(control.written).toHaveLength(1);
        expect(drainedLines()).toHaveLength(1);

        sendVideo(KEYFRAME);
        ws.bufferedAmount = FULL;
        sendVideo();
        expect(extraTimers()).toBe(1);
        ws.bufferedAmount = 0;
        vi.advanceTimersByTime(A_WHILE);
        send();
        expect(control.written).toHaveLength(2);
        expect(drainedLines()).toHaveLength(2);
    });

    it('that never ends costs one timer and no log lines', () => {
        for (let i = 0; i < 50; i++) {
            sendVideo();
            sendAudio();
        }
        const lines = h.infos.length + h.warns.length;
        ws.bufferedAmount = 1024 * 1024 + 1; // one byte above the low-water mark
        vi.advanceTimersByTime(10 * 60 * 1000);

        expect(extraTimers()).toBe(1);
        expect(h.infos.length + h.warns.length).toBe(lines);
        expect(h.warns).toHaveLength(1);
        expect(control.written).toEqual([]);
    });

    it('does not keep the process alive', () => {
        sendVideo();

        expect((connection as unknown as Internals).backlogTimer?.hasRef()).toBe(false);
    });

    it.each([
        ['the session is released', () => connection.release()],
        ['the browser is gone', () => ws.emit('close')],
    ])('leaves no timer once %s', (_name, end) => {
        sendVideo();
        expect(extraTimers()).toBe(1);
        end();

        expect(vi.getTimerCount()).toBe(0);
        ws.bufferedAmount = 0;
        vi.advanceTimersByTime(A_WHILE);
        expect(control.written).toEqual([]);
        expect(drainedLines()).toEqual([]);
    });

    it('is not watched on a socket that is closing, even if packets still arrive', () => {
        sendVideo();
        expect(extraTimers()).toBe(1);
        ws.readyState = ws.CLOSING;
        vi.advanceTimersByTime(A_WHILE);
        expect(extraTimers()).toBe(0);

        sendVideo();
        sendAudio();
        expect(extraTimers()).toBe(0);
        expect(control.written).toEqual([]);
    });
});

// The same on a real ws socket: its own unsent count, a client that stops reading
// and reads again, and not one packet from the device in between.
describe('ScrcpyConnection — a backlog on a real socket', () => {
    let wss: WebSocketServer | undefined;
    let client: net.Socket | undefined;

    afterEach(async () => {
        client?.destroy();
        for (const c of wss?.clients ?? []) c.terminate();
        await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
        wss = undefined;
        client = undefined;
    });

    it('asks for a keyframe when the browser has caught up and the device sends nothing', async () => {
        connection.release();
        vi.useRealTimers();
        const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
        wss = server;
        await new Promise<void>((r) => server.once('listening', () => r()));
        const accepted = new Promise<WebSocket>((r) => server.once('connection', r));
        client = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1');
        client.on('data', () => {});
        client.write(
            'GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
                `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
        const socket = await accepted;
        client.pause();
        h.warns.length = 0;
        openSession(socket);

        // Ends on the event, not a clock: the first shed frame logs the warning.
        const PACKET_CAP = 4000;
        for (let i = 0; i < PACKET_CAP && h.warns.length === 0; i++) video.emit('data', wire(64 * 1024));
        expect(h.warns).toHaveLength(1);
        expect(control.written).toEqual([]);

        client.resume();
        await waitFor(() => expect(control.written).toEqual([[17]]));
        expect(h.infos.filter((line) => line.includes('backlog drained'))).toHaveLength(1);
    });
});
