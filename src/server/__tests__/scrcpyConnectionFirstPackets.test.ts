import { EventEmitter } from 'node:events';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';
import { ChannelId } from '../../common/ChannelId';
import { AUDIO_DISABLED, AUDIO_ERROR, CODEC_ID } from '../../common/ScrcpyCodec';
import { waitFor } from '../../testSupport/waitFor';

/**
 * Everything a device sends reaches the browser, from its first byte on.
 *
 * A session reads its sockets in turns: 80 bytes of the video socket, then 4 of
 * the audio socket, and only then the packets of both. Between two readers a
 * socket used to go on flowing, and what came in then was dropped: above all
 * the config packet and the keyframe a stream begins with, while the audio
 * socket was still awaited.
 *
 * The sockets are real ones on 127.0.0.1, and so are the listener, the metadata
 * parsing and the frame reading. Only adb is replaced: the "device" connects
 * when scrcpy-server is launched. A row knows that bytes have arrived from the
 * socket's own count of them, never from a time that has passed.
 */

const h = vi.hoisted(() => ({
    sdk: '34',
    launched: undefined as ((child: { killed: boolean }) => void) | undefined,
    /** The port of the reverse tunnel, or of the forward one. */
    port: 0,
}));

vi.mock('../AdbClient', () => ({
    AdbClient: class {
        shell = async (_serial: string, cmd: string) => (cmd.startsWith('getprop') ? h.sdk : '');
        reverse = async (_serial: string, _remote: string, local: string) => {
            h.port = Number(local.replace('tcp:', ''));
        };
        forward = async (_serial: string, local: string) => {
            h.port = Number(local.replace('tcp:', ''));
        };
        removeReverse = async () => {};
        removeForward = async () => {};
        shellSpawn = () => {
            const child = Object.assign(new EventEmitter(), {
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                killed: false,
                kill: () => {
                    child.killed = true;
                    return true;
                },
            });
            h.launched?.(child);
            return child;
        };
    },
}));

vi.mock('../ensureScrcpyServerPushed', () => ({ ensureScrcpyServerPushed: async () => {} }));

vi.mock('../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb', dependenciesPath: '/deps' }) },
}));

vi.mock('../goog-device/services/ControlCenter', () => ({
    ControlCenter: { hasInstance: () => false },
}));

vi.mock('../scrcpyServerVersion', () => ({ getInstalledScrcpyServerVersion: () => '5.0' }));

vi.mock('../Logger', () => {
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    return { Logger: { for: () => logger } };
});

import { ScrcpyConnection, SESSION_FAILED_CLOSE_CODE } from '../ScrcpyConnection';
import { FakeWs, videoMetadata } from './helpers/fakeStreamSession';

type Kind = 'config' | 'keyframe' | 'frame';
type Channel = 'video' | 'audio' | 'control';
const DEVICE_FLAGS = { config: 1n << 62n, keyframe: 1n << 61n, frame: 0n } as const;

/** One media packet as scrcpy-server frames it, with a content of its own. */
function packet(kind: Kind, id: number, size = 40): Buffer {
    const bytes = Buffer.alloc(12 + size, id);
    bytes.writeBigUInt64BE(DEVICE_FLAGS[kind] | BigInt(id), 0);
    bytes.writeUInt32BE(size, 8);
    return bytes;
}
const FIRST_PICTURE = [packet('config', 1), packet('keyframe', 2, 5000), packet('frame', 3), packet('frame', 4)];
const FIRST_SOUND = [packet('config', 11, 19), packet('frame', 12), packet('frame', 13)];

function codecId(id: number): Buffer {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(id);
    return bytes;
}
const OPUS = codecId(CODEC_ID.OPUS);
const HEAD = videoMetadata(CODEC_ID.H264);

let ws: FakeWs;
let connection: ScrcpyConnection | undefined;
let phone: { [name in Channel]?: net.Socket } & { child: EventEmitter & { killed: boolean } };
/** What the device got on its control socket: a keyframe request is the byte 17. */
let asked: Buffer[];
let forwarded: net.Server | undefined;

const internals = () =>
    connection as unknown as { [name in `${Channel}Socket`]?: net.Socket } & {
        tcpServer?: net.Server;
        stallTimer?: unknown;
        released: boolean;
    };
const ours = (channel: Channel) => internals()[`${channel}Socket`];

/** The packets the browser was sent on `channel`, with the device's flags put back, to compare with what was sent. */
function received(channel: ChannelId.VIDEO | ChannelId.AUDIO): Buffer[] {
    return ws.send.mock.calls
        .map(([message]) => message)
        .filter((message) => message[0] === channel)
        .map((message) => {
            const bytes = Buffer.from(message.subarray(1));
            // The browser's flags sit one bit higher (FrameReader.ts).
            const header = bytes.readBigUInt64BE(0);
            const flags = header & (3n << 62n);
            bytes.writeBigUInt64BE((header & ~(3n << 62n)) | (flags >> 1n), 0);
            return bytes;
        });
}
const hasMetadata = () => ws.send.mock.calls.some(([message]) => message[0] === ChannelId.METADATA);
const metadata = () =>
    JSON.parse(ws.send.mock.calls.find(([message]) => message[0] === ChannelId.METADATA)![0].toString('utf8', 1));

/** Write to one of the device's sockets and wait until our side has taken it in. */
async function send(channel: Channel, ...bytes: Buffer[]): Promise<void> {
    const all = Buffer.concat(bytes);
    const before = ours(channel)?.bytesRead ?? 0;
    phone[channel]!.write(all);
    await waitFor(() => expect(ours(channel)?.bytesRead).toBe(before + all.length), { interval: 5 });
}

async function connect(): Promise<net.Socket> {
    const socket = net.connect(h.port, '127.0.0.1');
    socket.setNoDelay(true);
    socket.on('error', () => {});
    await new Promise((resolve) => socket.once('connect', resolve));
    return socket;
}

/** Open a session, and the device's sockets in scrcpy-server's order. Nothing is written on them yet. */
async function open({ audio = true } = {}): Promise<void> {
    const launched = new Promise<typeof phone.child>((resolve) => {
        h.launched = (child) => resolve(child as typeof phone.child);
    });
    connection = ScrcpyConnection.processRequest(ws as never, {
        action: ACTION.STREAM_SCRCPY,
        url: new URL(`http://localhost/?action=stream&udid=device-1${audio ? '' : '&audio=false'}`),
        request: {} as never,
    });
    phone = { child: await launched };
    phone.video = await connect();
    if (audio) phone.audio = await connect();
    phone.control = await connect();
    phone.control.on('data', (bytes) => asked.push(bytes));
    await waitFor(() => expect(ours('control')).toBeDefined(), { interval: 5 });
}

/** The session is up; one more frame shows that the picture flows, and that nothing before it is still on its way. */
async function lastFrame(): Promise<Buffer> {
    await waitFor(() => expect(hasMetadata()).toBe(true), { interval: 5 });
    const last = packet('frame', 99);
    phone.video!.write(last);
    await waitFor(() => expect(received(ChannelId.VIDEO).at(-1)).toEqual(last), { interval: 5 });
    return last;
}

/** Every device socket is closed at both ends, the listener is gone, and no timer is left. */
async function expectNothingLeft(): Promise<void> {
    for (const channel of ['video', 'audio', 'control'] as const) {
        if (!phone[channel]) continue;
        phone[channel].resume();
        await waitFor(() => expect(phone[channel]!.closed).toBe(true), { interval: 5 });
        expect(ours(channel)?.destroyed ?? true).toBe(true);
    }
    expect(internals().tcpServer?.listening ?? false).toBe(false);
    expect(internals().stallTimer).toBeUndefined();
    expect(internals().released).toBe(true);
}

beforeEach(() => {
    h.sdk = '34';
    ws = new FakeWs();
    asked = [];
});

afterEach(async () => {
    connection?.release();
    connection = undefined;
    for (const channel of ['video', 'audio', 'control'] as const) phone[channel]?.destroy();
    if (forwarded) await new Promise((resolve) => forwarded!.close(resolve));
    forwarded = undefined;
    vi.restoreAllMocks();
});

describe('ScrcpyConnection: the first video packets', () => {
    it('sent together with the 80 bytes, while the sound is still awaited, all arrive', async () => {
        await open();
        await send('video', HEAD, ...FIRST_PICTURE);
        await send('audio', OPUS);
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
        // The config packet came first, so there was nothing to ask for.
        expect(asked).toEqual([]);
    });

    it('sent one by one after the 80 bytes, while the sound is still awaited, all arrive', async () => {
        await open();
        await send('video', HEAD);
        for (const one of FIRST_PICTURE) await send('video', one);
        await send('audio', OPUS);
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
        expect(asked).toEqual([]);
    });

    it('sent together with the 80 bytes, with the sound there before them, all arrive', async () => {
        await open();
        await send('audio', OPUS);
        await send('video', HEAD, ...FIRST_PICTURE);
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
    });

    it('larger than a socket takes in while nobody reads it, all arrive', async () => {
        await open();
        const large = [packet('config', 1), packet('keyframe', 2, 3_000_000), packet('frame', 3)];
        phone.video!.write(Buffer.concat([HEAD, ...large]));
        await waitFor(() => expect(ours('video')!.bytesRead).toBeGreaterThan(HEAD.length + large[0]!.length), {
            interval: 5,
        });
        await send('audio', OPUS);
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO).map((one) => one.length)).toEqual([...large, last].map((one) => one.length));
        expect(Buffer.concat(received(ChannelId.VIDEO)).equals(Buffer.concat([...large, last]))).toBe(true);
    });

    it('a packet that is cut where the reader changes arrives whole', async () => {
        await open();
        const [config, keyframe] = FIRST_PICTURE as [Buffer, Buffer];
        await send('video', HEAD, config, keyframe.subarray(0, 700));
        await send('audio', OPUS);
        await waitFor(() => expect(hasMetadata()).toBe(true), { interval: 5 });
        await send('video', keyframe.subarray(700));
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([config, keyframe, last]);
    });

    it('the 80 bytes in single bytes, and a picture right behind them', async () => {
        await open();
        for (const byte of HEAD) await send('video', Buffer.from([byte]));
        await send('video', ...FIRST_PICTURE);
        await send('audio', OPUS);
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
        expect(metadata()).toMatchObject({ deviceName: 'Fake Phone', videoCodec: 'h264', audioCodec: 'opus' });
    });

    it('exactly the 80 and the 4 bytes, and the packets only when the session is up', async () => {
        await open();
        await send('video', HEAD);
        await send('audio', OPUS);
        await waitFor(() => expect(hasMetadata()).toBe(true), { interval: 5 });
        await send('video', ...FIRST_PICTURE);
        await send('audio', ...FIRST_SOUND);
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
        await waitFor(() => expect(received(ChannelId.AUDIO)).toEqual(FIRST_SOUND), { interval: 5 });
    });

    it('with the sound off', async () => {
        await open({ audio: false });
        await send('video', HEAD, ...FIRST_PICTURE);
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
        expect(metadata().audioCodec).toBe('disabled');
    });

    it.each([
        ['disabled', AUDIO_DISABLED],
        ['error', AUDIO_ERROR],
    ])('with the sound refused by the device (%s), whose socket then ends', async (audioCodec, status) => {
        await open();
        await send('video', HEAD, ...FIRST_PICTURE);
        phone.audio!.end(codecId(status));
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
        expect(metadata().audioCodec).toBe(audioCodec);
        expect(ws.close).not.toHaveBeenCalled();
    });

    it('over the forward tunnel, all sent together with its first byte', async () => {
        h.sdk = '25';
        const accepted: net.Socket[] = [];
        const launched = new Promise<typeof phone.child>((resolve) => {
            h.launched = (child) => resolve(child as typeof phone.child);
        });
        connection = ScrcpyConnection.processRequest(ws as never, {
            action: ACTION.STREAM_SCRCPY,
            url: new URL('http://localhost/?action=stream&udid=device-1'),
            request: {} as never,
        });
        phone = { child: await launched };
        forwarded = net.createServer((socket) => {
            socket.on('error', () => {});
            accepted.push(socket);
            phone[accepted.length === 1 ? 'video' : 'control'] = socket;
            if (accepted.length === 1) socket.write(Buffer.concat([Buffer.alloc(1), HEAD, ...FIRST_PICTURE]));
        });
        await new Promise<void>((resolve) => forwarded!.listen(h.port, '127.0.0.1', resolve));
        const last = await lastFrame();
        expect(received(ChannelId.VIDEO)).toEqual([...FIRST_PICTURE, last]);
    });
});

describe('ScrcpyConnection: the first bytes of the other two sockets', () => {
    it.each([
        ['together with the 4 bytes', [Buffer.concat([OPUS, ...FIRST_SOUND])]],
        ['right after the 4 bytes', [OPUS, ...FIRST_SOUND]],
    ])('sound packets sent %s all arrive', async (_when, writes) => {
        await open();
        await send('video', HEAD);
        for (const one of writes) phone.audio!.write(one);
        await lastFrame();
        const last = packet('frame', 98);
        phone.audio!.write(last);
        await waitFor(() => expect(received(ChannelId.AUDIO).at(-1)).toEqual(last), { interval: 5 });
        expect(received(ChannelId.AUDIO)).toEqual([...FIRST_SOUND, last]);
    });

    it('sound packets that wait for the 80 bytes of the video all arrive', async () => {
        await open();
        await send('audio', OPUS, ...FIRST_SOUND);
        await send('video', HEAD);
        await lastFrame();
        const last = packet('frame', 98);
        phone.audio!.write(last);
        await waitFor(() => expect(received(ChannelId.AUDIO).at(-1)).toEqual(last), { interval: 5 });
        expect(received(ChannelId.AUDIO)).toEqual([...FIRST_SOUND, last]);
    });

    it('what the device says on the control socket before the session is up arrives', async () => {
        await open();
        await send('control', Buffer.from('early'));
        await send('video', HEAD);
        await send('audio', OPUS);
        await lastFrame();
        phone.control!.write('late');
        const said = () =>
            Buffer.concat(
                ws.send.mock.calls
                    .map(([message]) => message)
                    .filter((message) => message[0] === ChannelId.DEVICE_MSG)
                    .map((message) => message.subarray(1)),
            ).toString();
        await waitFor(() => expect(said()).toBe('earlylate'), { interval: 5 });
    });
});

describe('ScrcpyConnection: the device goes away while the session starts', () => {
    /** The cable is pulled: every socket ends, and so does the adb that ran scrcpy-server. */
    function goAway(): void {
        for (const channel of ['video', 'audio', 'control'] as const) phone[channel]?.end();
        phone.child.emit('exit', 1, null);
    }
    const exited = [SESSION_FAILED_CLOSE_CODE, 'scrcpy-server exited (code 1)'];

    it.each<[string, () => Promise<void>]>([
        ['before its 80 bytes', async () => {}],
        ['in the middle of its 80 bytes', () => send('video', HEAD.subarray(0, 40))],
        ['between the 80 bytes and the sound', () => send('video', HEAD)],
        ['there, with a picture nobody has read yet', () => send('video', HEAD, ...FIRST_PICTURE)],
    ])('%s: the session fails, and nothing is left', async (_when, sendFirst) => {
        await open();
        await sendFirst();
        goAway();
        expect(ws.close.mock.calls).toEqual([exited]);
        await expectNothingLeft();
        expect(ws.send).not.toHaveBeenCalled();
    });

    // The wait for the sound hears no end: scrcpy-server's own end, or the viewer's, is what finishes it.
    it.each<[string, () => void, unknown[]]>([
        ['scrcpy-server exits', () => phone.child.emit('exit', 1, null), [exited]],
        ['the viewer leaves', () => ws.browserLeaves(), []],
    ])(
        'its sockets end while the sound is awaited and the video is paused: the session waits until %s',
        async (_who, end, closes) => {
            await open();
            await send('video', HEAD, ...FIRST_PICTURE);
            expect(ours('video')!.isPaused()).toBe(true);
            for (const channel of ['video', 'audio', 'control'] as const) phone[channel]!.end();
            // The sound's socket is the one being read, so its end is heard.
            await waitFor(() => expect(ours('audio')!.closed).toBe(true), { interval: 5 });
            expect(internals().released).toBe(false);
            expect(ws.close).not.toHaveBeenCalled();

            end();
            expect(internals().released).toBe(true);
            expect(ws.close.mock.calls.filter(([code]) => code !== undefined)).toEqual(closes);
            await expectNothingLeft();
            expect(hasMetadata()).toBe(false);
        },
    );

    it('its video socket ends before the sound answers: the picture it had sent arrives, then the session fails', async () => {
        await open();
        await send('video', HEAD, ...FIRST_PICTURE);
        phone.video!.end();
        await send('audio', OPUS);
        await waitFor(() => expect(ws.close).toHaveBeenCalled(), { interval: 5 });
        expect(ws.close.mock.calls).toEqual([[SESSION_FAILED_CLOSE_CODE, 'the device stopped sending video']]);
        expect(received(ChannelId.VIDEO)).toEqual(FIRST_PICTURE);
        await expectNothingLeft();
    });

    it('once the session is up: the session fails, and nothing is left', async () => {
        await open();
        await send('video', HEAD, ...FIRST_PICTURE);
        await send('audio', OPUS);
        await lastFrame();
        phone.video!.end();
        await waitFor(() => expect(ws.close).toHaveBeenCalled(), { interval: 5 });
        expect(ws.close.mock.calls).toEqual([[SESSION_FAILED_CLOSE_CODE, 'the device stopped sending video']]);
        await expectNothingLeft();
    });
});
