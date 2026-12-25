import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';
import { ChannelId } from '../../common/ChannelId';
import { CODEC_ID } from '../../common/ScrcpyCodec';

/**
 * #1019: some encoders start with media frames and no config packet, which the
 * browser needs to configure its decoder for H.264, H.265 and AV1. The server
 * asks for a reset (`TYPE_RESET_VIDEO`), which brings config and a keyframe.
 *
 * A reset restarts the encoder, so asking when nothing is wrong costs time: a
 * timer that asked after 1 s kept restarting an encoder that needs longer than
 * that for its first packet, and a VP8 stream, which needs no config packet, was
 * restarted three times. These tests drive the real connection, from the bytes
 * on the device sockets to the bytes on the control socket.
 */

const h = vi.hoisted(() => ({ logged: [] as string[] }));

vi.mock('../AdbClient', () => ({
    AdbClient: class {
        shell = async (_serial: string, cmd: string) => (cmd.startsWith('getprop') ? '34' : '');
        reverse = async () => {};
        removeReverse = async () => {};
        removeForward = async () => {};
        shellSpawn = () =>
            Object.assign(new EventEmitter(), {
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                killed: false,
                kill: () => true,
            });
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
    const note = (...args: unknown[]) => void h.logged.push(args.map(String).join(' '));
    const logger = { info: note, warn: note, error: note, debug() {} };
    return { Logger: { for: () => logger } };
});

import { isConfiglessCodec, WEBCODECS_CODEC_STRING } from '../../app/player/webCodecsConfig';
import { CONFIG_PACKET_CODECS, ScrcpyConnection } from '../ScrcpyConnection';
import { audioOffMetadata, FakeDeviceSocket, FakeWs, mediaPacket, videoMetadata } from './helpers/fakeStreamSession';

const RESET_VIDEO = 17;
/** When the server's own no-config check runs. */
const STALL_CHECK_MS = 8000;

type Steps = {
    createTcpServer(): Promise<unknown>;
    acceptSockets(): Promise<unknown[]>;
};
const steps = ScrcpyConnection.prototype as unknown as Steps;

let connection: ScrcpyConnection | undefined;

/** Open a session whose device negotiated `codec`, whatever the browser asked for. */
async function open(codec: keyof typeof CODEC_ID, requested = 'h265') {
    const video = new FakeDeviceSocket();
    const audio = new FakeDeviceSocket();
    const control = new FakeDeviceSocket();
    video.feed(videoMetadata(CODEC_ID[codec]));
    audio.feed(audioOffMetadata());
    vi.spyOn(steps, 'acceptSockets').mockResolvedValue([video, audio, control]);
    const ws = new FakeWs();
    connection = ScrcpyConnection.processRequest(ws as never, {
        action: ACTION.STREAM_SCRCPY,
        url: new URL(`http://localhost/?action=stream&udid=device-1&videoCodec=${requested}`),
        request: {} as never,
    });
    // The session is up once the browser has been sent the metadata. Flushes
    // promises only; the fake clock does not move.
    const sentMetadata = () => ws.send.mock.calls.some(([msg]) => msg[0] === ChannelId.METADATA);
    for (let i = 0; i < 100 && !sentMetadata(); i++) await vi.advanceTimersByTimeAsync(0);
    expect(sentMetadata()).toBe(true);
    return { video, control };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(steps, 'createTcpServer').mockResolvedValue({ server: { close() {} }, port: 1 });
});

afterEach(() => {
    connection?.release();
    connection = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('ScrcpyConnection: when the server asks for the missing config packet', () => {
    // The server cannot import the player's list, so this is what keeps them equal.
    it('asks for exactly the codecs the browser player configures from a config packet', () => {
        const player = Object.keys(WEBCODECS_CODEC_STRING).filter((codec) => !isConfiglessCodec(codec));
        expect(player.length).toBeGreaterThan(0);
        expect([...CONFIG_PACKET_CODECS].sort()).toEqual(player.sort());
    });

    it.each(['H264', 'H265', 'AV1'] as const)('%s, config first: never asks', async (codec) => {
        const { video, control } = await open(codec);

        video.feed(mediaPacket('config'));
        video.feed(mediaPacket('keyframe'));
        await vi.advanceTimersByTimeAsync(30_000);

        expect(control.writes).toEqual([]);
    });

    it.each(['H264', 'H265', 'AV1'] as const)('%s, a media frame first: asks at once, and only once', async (codec) => {
        const { video, control } = await open(codec);
        // The reset is what makes this encoder send its config packet.
        control.onWrite = () => {
            video.feed(mediaPacket('config'));
            video.feed(mediaPacket('keyframe'));
        };

        video.feed(mediaPacket('frame'));
        expect(control.writes).toEqual([RESET_VIDEO]);

        video.feed(mediaPacket('frame'));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(control.writes).toEqual([RESET_VIDEO]);
    });

    it('an encoder that never sends its config is asked three times, 2 s apart, and then left alone', async () => {
        const { video, control } = await open('H264');
        const askedAt: number[] = [];
        const opened = Date.now();
        control.onWrite = () => askedAt.push(Date.now() - opened);

        // It goes on sending frames, past the 8 s check too.
        for (let second = 0; second < 30; second++) {
            video.feed(mediaPacket('frame'));
            await vi.advanceTimersByTimeAsync(1000);
        }

        expect(control.writes).toEqual([RESET_VIDEO, RESET_VIDEO, RESET_VIDEO]);
        expect(askedAt).toEqual([0, 2000, 4000]);
    });

    it.each([
        ['before it sent anything, with the 8 s check pending', false],
        ['after the first request, with a retry and the 8 s check pending', true],
    ])('a session released %s leaves no timer, and nothing is sent or logged afterwards', async (_when, asked) => {
        const { video, control } = await open('H264');
        if (asked) video.feed(mediaPacket('frame'));
        const written = asked ? [RESET_VIDEO] : [];
        expect(control.writes).toEqual(written);
        expect(vi.getTimerCount()).toBeGreaterThan(0);

        connection!.release();

        // The count, because a write after a release would be refused by the
        // destroyed socket and so prove nothing.
        expect(vi.getTimerCount()).toBe(0);
        h.logged.length = 0;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(control.writes).toEqual(written);
        expect(h.logged).toEqual([]);
    });

    it('a slow encoder that sends its config after 2.5 s is never reset', async () => {
        const { video, control } = await open('H265');
        // A reset restarts the encoder, and its 2.5 s with it.
        let warmUp: NodeJS.Timeout | undefined;
        const restart = () => {
            clearTimeout(warmUp);
            warmUp = setTimeout(() => {
                video.feed(mediaPacket('config'));
                video.feed(mediaPacket('keyframe'));
            }, 2500);
        };
        control.onWrite = restart;
        restart();

        await vi.advanceTimersByTimeAsync(30_000);

        expect(control.writes).toEqual([]);
    });

    it.each(['H264', 'H265', 'AV1'] as const)('%s, nothing sent: left alone until the 8 s check', async (codec) => {
        const { control } = await open(codec);

        await vi.advanceTimersByTimeAsync(STALL_CHECK_MS - 1);
        expect(control.writes).toEqual([]);

        await vi.advanceTimersByTimeAsync(1);
        expect(control.writes).toEqual([RESET_VIDEO]);
    });

    it.each(['VP8', 'VP9'] as const)(
        '%s: never asks, with frames or without, whatever codec was requested',
        async (codec) => {
            const { video, control } = await open(codec, 'h265');

            video.feed(mediaPacket('keyframe'));
            video.feed(mediaPacket('frame'));
            await vi.advanceTimersByTimeAsync(30_000);
            expect(control.writes).toEqual([]);

            connection!.release();
            const silent = await open(codec, 'h265');
            await vi.advanceTimersByTimeAsync(30_000);
            expect(silent.control.writes).toEqual([]);
        },
    );

    it('goes by the codec the device negotiated: H.264 after a VP8 request still asks', async () => {
        const { video, control } = await open('H264', 'vp8');

        video.feed(mediaPacket('keyframe'));

        expect(control.writes).toEqual([RESET_VIDEO]);
    });
});
