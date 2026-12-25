// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A browser plays no sound before the first click in the page, and may pause it
 * again later (a tab in the background, a phone call: Safari's `interrupted`).
 * The click and key listeners that bring it back used to go after their first
 * use, so sound paused a second time stayed off until the stream was reopened.
 *
 * The real StreamClientScrcpy and AudioPlayer run here; the socket, the video
 * player, the toolbox and the browser's audio classes are faked.
 */

const h = vi.hoisted(() => ({
    demuxers: [] as Array<{ metadata(): void; fireClose(code: number): void }>,
}));

vi.mock('../../../ScrcpyDemuxer', () => {
    class ScrcpyDemuxer {
        private metadataCb?: (meta: unknown) => void;
        private disconnectCb?: (ev: CloseEvent) => void;
        constructor() {
            h.demuxers.push(this);
        }
        onVideoFrame(): void {}
        onAudioFrame(): void {}
        onDeviceMessage(): void {}
        onMetadata(cb: (meta: unknown) => void): void {
            this.metadataCb = cb;
        }
        onSessionChange(): void {}
        onDisconnect(cb: (ev: CloseEvent) => void): void {
            this.disconnectCb = cb;
        }
        sendControl(): void {}
        close(): void {}
        /** The device answered: this is where the audio player is made. */
        metadata(): void {
            this.metadataCb?.({
                deviceName: 'd',
                videoCodec: 'h264',
                audioCodec: 'raw',
                screenWidth: 1,
                screenHeight: 1,
            });
        }
        fireClose(code: number): void {
            this.disconnectCb?.({ code, reason: '' } as CloseEvent);
        }
    }
    return { ScrcpyDemuxer };
});

vi.mock('../../toolbox/GoogToolBox', () => ({
    GoogToolBox: {
        createToolBox: () => ({ getHolderElement: () => document.createElement('div'), setTakesControl: () => {} }),
    },
}));

vi.mock('../../../interactionHandler/FeaturedInteractionHandler', () => ({
    FeaturedInteractionHandler: class {
        release(): void {}
        setDpadMode(): void {}
    },
}));

vi.mock('../../../player/webCodecsConfig', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../player/webCodecsConfig')>()),
    probeDecodeSupport: async () => true,
}));

import { waitFor } from '../../../../testSupport/waitFor';
import type { ParamsStreamScrcpy } from '../../../../types/ParamsStreamScrcpy';
import { AudioPlayer } from '../../../audio/AudioPlayer';
import { settingsService } from '../../../client/SettingsService';
import type { PlayerClass } from '../../../player/BasePlayer';
import VideoSettings from '../../../VideoSettings';
import { StreamClientScrcpy } from '../StreamClientScrcpy';

const settings = () =>
    new VideoSettings({
        bitrate: 8000000,
        maxFps: 30,
        iFrameInterval: 2,
        bounds: null,
        sendFrameMeta: false,
        lockedVideoOrientation: -1,
    });

class FakePlayer {
    public static playerFullName = 'webcodecs';
    public static playerCodeName = 'webcodecs';
    public static storageKeyPrefix = 'fake';
    public static isSupported(): boolean {
        return true;
    }
    public static getFitToScreenStatus(): boolean {
        return true;
    }
    on(): void {}
    getVideoSettings(): VideoSettings {
        return settings();
    }
    setParent(): void {}
    pause(): void {}
    stop(): void {}
    setVideoSettings(): void {}
    setSessionInfo(): void {}
    getName(): string {
        return 'fake';
    }
}

class FakeAudioContext {
    public static created: FakeAudioContext[] = [];
    public static loadFails = false;
    public state = 'suspended';
    public onstatechange: (() => void) | null = null;
    public destination = {};
    public gain = { value: 1 };
    public refuses = false;
    public audioWorklet = {
        addModule: () => (FakeAudioContext.loadFails ? Promise.reject(new Error('no worklet')) : Promise.resolve()),
    };
    public resume = vi.fn(() => {
        if (this.refuses) return Promise.reject(new DOMException('not now', 'InvalidStateError'));
        this.state = 'running';
        this.onstatechange?.();
        return Promise.resolve();
    });
    constructor() {
        FakeAudioContext.created.push(this);
    }
    createGain() {
        return { gain: this.gain, connect() {}, disconnect() {} };
    }
    close(): Promise<void> {
        this.state = 'closed';
        return Promise.resolve();
    }
    pausedByBrowser(state: string): void {
        this.state = state;
        this.onstatechange?.();
    }
}

/** What is still listening on the document, by event name. */
let listening: string[];

beforeEach(() => {
    h.demuxers.length = 0;
    FakeAudioContext.created = [];
    FakeAudioContext.loadFails = false;
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal(
        'AudioWorkletNode',
        class {
            public port = { postMessage() {} };
            connect(): void {}
            disconnect(): void {}
        },
    );
    class FakeURL extends URL {
        static override createObjectURL = vi.fn(() => 'blob:fake');
        static override revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', FakeURL);
    StreamClientScrcpy.registerPlayer(FakePlayer as unknown as PlayerClass);
    vi.spyOn(settingsService, 'hydrateDevice').mockResolvedValue();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    listening = [];
    const { addEventListener, removeEventListener } = document;
    vi.spyOn(document, 'addEventListener').mockImplementation((...args: unknown[]) => {
        listening.push(args[0] as string);
        Reflect.apply(addEventListener, document, args);
    });
    vi.spyOn(document, 'removeEventListener').mockImplementation((...args: unknown[]) => {
        const at = listening.indexOf(args[0] as string);
        if (at >= 0) listening.splice(at, 1);
        Reflect.apply(removeEventListener, document, args);
    });
});

afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

const stops: Array<() => void> = [];

/** A stream whose device has answered, and its AudioContext. */
async function stream() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const count = h.demuxers.length + 1;
    const params = { action: 'stream', udid: 'd', player: 'webcodecs', videoCodec: 'h264' } as ParamsStreamScrcpy;
    const { instance, stop } = StreamClientScrcpy.start(params, undefined, true, settings(), container, () => {});
    stops.push(stop);
    await waitFor(() => expect(h.demuxers.length).toBe(count));
    const socket = h.demuxers[count - 1]!;
    return { instance, stop, socket, container, context: await answered(socket) };
}

async function answered(socket: { metadata(): void }): Promise<FakeAudioContext> {
    socket.metadata();
    const context = FakeAudioContext.created.at(-1)!;
    await waitFor(() => expect(context.onstatechange).not.toBeNull());
    await Promise.resolve();
    return context;
}

const click = (target: EventTarget = document.body) => target.dispatchEvent(new Event('click', { bubbles: true }));
const key = () => document.body.dispatchEvent(new Event('keydown', { bubbles: true }));

describe('sound the browser has paused comes back with a click or a key', () => {
    it.each(['suspended', 'interrupted'])('a second time as well (%s)', async (state) => {
        const { context } = await stream();
        click();
        expect(context.state).toBe('running');

        context.pausedByBrowser(state);
        click();
        expect(context.state).toBe('running');

        context.pausedByBrowser(state);
        key();
        expect(context.state).toBe('running');
    });

    it('while it plays, a click or a key does nothing', async () => {
        const { context } = await stream();
        click();
        context.resume.mockClear();

        click();
        key();

        expect(context.resume).not.toHaveBeenCalled();
    });

    // Other code takes keys and touches for the device and stops them on the way up.
    it.each(['pointerup', 'touchend', 'click', 'keydown'])(
        'a %s counts although it never reaches the document, and is left as it was',
        async (type) => {
            const { context, container } = await stream();
            const swallow = (event: Event) => event.stopPropagation();
            document.body.addEventListener(type, swallow);
            const event = new Event(type, { bubbles: true, cancelable: true });

            container.dispatchEvent(event);

            document.body.removeEventListener(type, swallow);
            expect(context.state).toBe('running');
            expect(event.defaultPrevented).toBe(false);
        },
    );

    // On a phone the first gesture in the page is often a tap on the picture. The
    // handler cancels it, so no click follows: the sound used to stay off.
    it('the first tap on the picture starts the sound, and the handler still gets it', async () => {
        const { FeaturedInteractionHandler } = await vi.importActual<
            typeof import('../../../interactionHandler/FeaturedInteractionHandler')
        >('../../../interactionHandler/FeaturedInteractionHandler');
        const { context, container } = await stream();
        const picture = document.createElement('canvas');
        container.appendChild(picture);
        const player = { getTouchableElement: () => picture, getScreenInfo: () => ({}) };
        const handler = new FeaturedInteractionHandler(player as never, { sendMessage() {} });
        const reachedDocument = vi.fn();
        document.addEventListener('touchend', reachedDocument);
        const tap = new TouchEvent('touchend', { bubbles: true, cancelable: true });

        picture.dispatchEvent(tap);

        document.removeEventListener('touchend', reachedDocument);
        handler.release();
        expect(tap.defaultPrevented).toBe(true); // which is why no click follows
        expect(reachedDocument).not.toHaveBeenCalled();
        expect(context.state).toBe('running');
    });

    it('a resume the browser refuses is no unhandled rejection, and the next click tries again', async () => {
        const { context } = await stream();
        context.refuses = true;
        click();
        await expect(context.resume.mock.results[0]!.value).rejects.toThrow('not now');

        context.refuses = false;
        click();
        expect(context.state).toBe('running');

        const player = new AudioPlayer('raw');
        stops.push(() => player.stop());
        await player.start();
        FakeAudioContext.created.at(-1)!.refuses = true;
        await expect(player.resume()).resolves.toBeUndefined();
        player.stop();
    });

    it('sound at volume 0 stays at volume 0', async () => {
        const { context, instance } = await stream();
        (instance as unknown as { audioPlayer: AudioPlayer }).audioPlayer.setVolume(0);

        click();
        context.pausedByBrowser('suspended');
        click();

        expect(context.gain.value).toBe(0);
    });

    it('of two streams, one that has ended is left alone', async () => {
        const first = await stream();
        const second = await stream();
        first.stop();
        first.context.resume.mockClear();

        click();

        expect(first.context.resume).not.toHaveBeenCalled();
        expect(second.context.resume).toHaveBeenCalledTimes(1);
    });

    it('Refresh on a stream that has ended listens again', async () => {
        const { instance, socket } = await stream();
        click();
        socket.fireClose(1006);

        instance.refreshStream();
        const context = await answered(h.demuxers.at(-1)!);
        click();
        expect(context.state).toBe('running');
        context.pausedByBrowser('suspended');
        click();
        expect(context.state).toBe('running');
    });
});

describe('no listener is left on the document', () => {
    it.each([
        ['stopped by the user', (s: Awaited<ReturnType<typeof stream>>) => s.stop()],
        ['ended by the device', (s: Awaited<ReturnType<typeof stream>>) => s.socket.fireClose(1000)],
        ['lost', (s: Awaited<ReturnType<typeof stream>>) => s.socket.fireClose(1006)],
    ])('once the stream is %s, without a click or after two', async (_name, end) => {
        const before = [...listening].sort();
        const quiet = await stream();
        end(quiet);
        expect([...listening].sort()).toEqual(before);

        const used = await stream();
        click();
        used.context.pausedByBrowser('suspended');
        click();
        end(used);
        expect([...listening].sort()).toEqual(before);
    });

    it('when the player could not start', async () => {
        const before = [...listening].sort();
        FakeAudioContext.loadFails = true;
        const player = new AudioPlayer('raw');
        stops.push(() => player.stop());

        await expect(player.start()).rejects.toThrow('no worklet');

        expect([...listening].sort()).toEqual(before);
    });

    it('after a refresh there is one set, not two', async () => {
        const { instance } = await stream();
        const one = [...listening].sort();

        instance.refreshStream();
        await answered(h.demuxers.at(-1)!);

        expect([...listening].sort()).toEqual(one);
    });
});
