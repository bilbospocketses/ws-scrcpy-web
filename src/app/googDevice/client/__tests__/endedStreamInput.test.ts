// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Which stream has the page's keyboard, mouse and touch. A page that embeds a
 * stream keeps its last picture after the stream has ended, and does not have
 * to call `stop()`: the input must go back to the page all the same, and come
 * back to the stream when Refresh connects it again.
 *
 * The stream client, the toolbar, KeyInputHandler and the UHID handlers are
 * real. Only the socket, the player and the touch handler are faked.
 */

const h = vi.hoisted(() => ({
    sockets: [] as Array<{
        sent: number[];
        fireClose(code: number): void;
        fireMetadata(): void;
    }>,
    /** Touch handlers now listening, each with the mode it is in. */
    touch: new Set<{ dpad: boolean }>(),
    decodeGate: undefined as Promise<void> | undefined,
}));

vi.mock('../../../ScrcpyDemuxer', () => ({
    ScrcpyDemuxer: class {
        /** The type byte of each control message. */
        public sent: number[] = [];
        private disconnectCb?: (ev: CloseEvent) => void;
        private metadataCb?: (meta: unknown) => void;
        constructor() {
            h.sockets.push(this);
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
        sendControl(message: { toUint8Array(): Uint8Array }): void {
            this.sent.push(message.toUint8Array()[0]!);
        }
        /** The browser reports a close asked for, too. */
        close(): void {
            this.fireClose(1005);
        }
        fireClose(code: number): void {
            this.disconnectCb?.({ code, reason: 'gone' } as CloseEvent);
        }
        fireMetadata(): void {
            this.metadataCb?.({
                deviceName: 'fake',
                videoCodec: 'h264',
                screenWidth: 1,
                screenHeight: 1,
                audioCodec: 'disabled',
            });
        }
    },
}));

vi.mock('../../../interactionHandler/FeaturedInteractionHandler', () => ({
    FeaturedInteractionHandler: class {
        public dpad = true;
        constructor() {
            h.touch.add(this);
        }
        setDpadMode(enabled: boolean): void {
            this.dpad = enabled;
        }
        release(): void {
            h.touch.delete(this);
        }
    },
}));

// The icons are SVG imports, which are irrelevant here and need a bundler.
vi.mock('../../../ui/SvgImage', () => ({
    default: {
        Icon: new Proxy({}, { get: (_target, key) => String(key) }),
        create: () => document.createElement('span'),
    },
}));

vi.mock('../../../player/webCodecsConfig', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../player/webCodecsConfig')>()),
    probeDecodeSupport: async () => {
        await h.decodeGate;
        return true;
    },
}));

import { pageKeyIsTaken, trackStreams } from '../../../../testSupport/runningStreams';
import { waitFor } from '../../../../testSupport/waitFor';
import { settingsService } from '../../../client/SettingsService';
import { ControlMessage } from '../../../controlMessage/ControlMessage';
import type { PlayerClass } from '../../../player/BasePlayer';
import { startStream } from '../../../public/startStream';
import type { StartStreamOptions } from '../../../public/types';
import VideoSettings from '../../../VideoSettings';
import { StreamClientScrcpy } from '../StreamClientScrcpy';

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
    public readonly supportsScreenshot = false;
    private readonly canvas = document.createElement('canvas');
    on(): void {}
    getVideoSettings(): VideoSettings {
        return new VideoSettings({ bitrate: 8000000, maxFps: 30, iFrameInterval: 2, bounds: null });
    }
    setVideoSettings(): void {}
    getTouchableElement(): HTMLCanvasElement {
        return this.canvas;
    }
    setSessionInfo(): void {}
    setParent(): void {}
    pause(): void {}
    stop(): void {}
    getName(): string {
        return 'fake';
    }
}

const { TYPE_KEYCODE, TYPE_UHID_CREATE, TYPE_UHID_INPUT } = ControlMessage;
const ENDS = [
    ['a normal end', 1000, 'onDisconnect'],
    ['a failure', 4005, 'onError'],
] as const;

let stopStreams = () => {};

beforeEach(() => {
    h.sockets.length = 0;
    h.touch.clear();
    h.decodeGate = undefined;
    stopStreams = trackStreams();
    StreamClientScrcpy.registerPlayer(FakePlayer as unknown as PlayerClass);
    vi.spyOn(settingsService, 'hydrateDevice').mockResolvedValue();
});

afterEach(() => {
    stopStreams();
    const left = { key: pageKeyIsTaken(), touch: h.touch.size };
    vi.restoreAllMocks();
    document.body.replaceChildren();
    // Nothing a test leaves behind may reach the next one.
    expect(left).toEqual({ key: false, touch: 0 });
});

/** A stream in a container of its own, with its toolbar. */
function embed(options: StartStreamOptions = {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const handle = startStream(container, 'device-1', { codec: 'h264', ...options });
    const box = (title: string): HTMLInputElement => {
        const label = container.querySelector<HTMLLabelElement>(`label[title="${title}"]`)!;
        return container.querySelector<HTMLInputElement>(`[id="${label.htmlFor}"]`)!;
    };
    return {
        container,
        handle,
        keyboardBox: () => box('Capture keyboard'),
        uhidBox: () => box('UHID Input (keyboard + mouse)'),
        refresh: () => container.querySelector<HTMLButtonElement>('button[title="Refresh stream"]')!.click(),
    };
}

/** The n-th socket opened in this test, once it is there. */
async function socket(n: number) {
    await waitFor(() => expect(h.sockets.length).toBeGreaterThanOrEqual(n));
    return h.sockets[n - 1]!;
}

const touchModes = () => Array.from(h.touch, (handler) => (handler.dpad ? 'd-pad' : 'touch'));

describe('an ended stream gives the keyboard back to the page', () => {
    it.each(ENDS)('after %s, before the page hears of it', async (_what, code, callback) => {
        const takenInCallback: boolean[] = [];
        embed({ [callback]: () => takenInCallback.push(pageKeyIsTaken()) });
        const live = await socket(1);
        expect(pageKeyIsTaken()).toBe(true);
        expect(live.sent).toEqual([TYPE_KEYCODE]);

        live.fireClose(code);
        const sent = live.sent.length;
        expect(takenInCallback).toEqual([false]);
        const field = document.body.appendChild(document.createElement('input'));
        expect(pageKeyIsTaken(field)).toBe(false);
        expect(pageKeyIsTaken(field, 'Tab')).toBe(false);
        expect(live.sent).toHaveLength(sent);
        expect(h.touch.size).toBe(0);
    });

    it.each(ENDS)('and leaves another stream its own, after %s', async (_what, code) => {
        embed();
        const first = await socket(1);
        const other = embed();
        const second = await socket(2);
        first.fireClose(code);
        first.sent.length = 0;
        second.sent.length = 0;

        expect(pageKeyIsTaken()).toBe(true);
        expect(first.sent).toEqual([]);
        expect(second.sent).toEqual([TYPE_KEYCODE]);
        expect(h.touch.size).toBe(1);
        other.handle.stop();
        expect(pageKeyIsTaken()).toBe(false);
    });
});

describe('Refresh on an ended stream', () => {
    it.each(ENDS)('brings back the keyboard and touch, after %s', async (_what, code) => {
        const stream = embed({ deviceKind: 'phone' });
        (await socket(1)).fireClose(code);
        stream.refresh();
        const again = await socket(2);

        expect(pageKeyIsTaken()).toBe(true);
        expect(again.sent).toEqual([TYPE_KEYCODE]);
        // In the mode the toolbar shows, which starts as touch on a phone.
        expect(touchModes()).toEqual(['touch']);
        stream.handle.stop();
        expect(pageKeyIsTaken()).toBe(false);
    });

    it('leaves the keyboard to the page when the box is not ticked', async () => {
        const stream = embed();
        const live = await socket(1);
        stream.keyboardBox().click();
        expect(pageKeyIsTaken()).toBe(false);
        live.fireClose(1000);
        stream.refresh();
        await socket(2);
        expect(pageKeyIsTaken()).toBe(false);
        expect(touchModes()).toEqual(['d-pad']);
    });

    it('can end again', async () => {
        const stream = embed();
        (await socket(1)).fireClose(1000);
        stream.refresh();
        (await socket(2)).fireClose(1000);
        expect(pageKeyIsTaken()).toBe(false);
        expect(h.touch.size).toBe(0);
    });

    it('leaves UHID off until its box is ticked again, since its devices ended with the connection', async () => {
        const stream = embed();
        const live = await socket(1);
        stream.uhidBox().click();
        expect(live.sent).toEqual([TYPE_UHID_CREATE, TYPE_UHID_CREATE]);
        expect(pageKeyIsTaken()).toBe(true);
        live.fireClose(1000);
        expect(pageKeyIsTaken()).toBe(false);

        stream.refresh();
        const again = await socket(2);
        again.fireMetadata();
        expect(pageKeyIsTaken()).toBe(false);
        stream.uhidBox().click();
        stream.uhidBox().click();
        again.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(again.sent).toEqual([TYPE_UHID_INPUT]);
        expect(h.touch.size).toBe(0);
    });

    it('brings back the keyboard and touch when UHID was unticked after the end', async () => {
        const stream = embed();
        const live = await socket(1);
        stream.uhidBox().click();
        live.fireClose(1000);
        stream.uhidBox().click();
        expect(h.touch.size).toBe(0);
        stream.refresh();
        const again = await socket(2);
        again.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(again.sent).toEqual([TYPE_KEYCODE]);
        expect(touchModes()).toEqual(['d-pad']);
    });
});

describe('the toolbar boxes on an ended stream', () => {
    it('ticking the keyboard box again takes nothing until Refresh', async () => {
        const stream = embed();
        (await socket(1)).fireClose(1000);
        stream.keyboardBox().click();
        stream.keyboardBox().click();
        expect(stream.keyboardBox().checked).toBe(true);
        expect(pageKeyIsTaken()).toBe(false);
        stream.refresh();
        await socket(2);
        expect(pageKeyIsTaken()).toBe(true);
    });

    it('a box unticked after the end stays off after Refresh', async () => {
        const stream = embed();
        (await socket(1)).fireClose(1000);
        stream.keyboardBox().click();
        stream.refresh();
        await socket(2);
        expect(pageKeyIsTaken()).toBe(false);
    });

    it('ticking and unticking UHID takes neither the keyboard nor touch', async () => {
        const stream = embed();
        (await socket(1)).fireClose(1000);
        stream.uhidBox().click();
        expect(pageKeyIsTaken()).toBe(false);
        stream.uhidBox().click();
        expect(pageKeyIsTaken()).toBe(false);
        expect(h.touch.size).toBe(0);
    });
});

describe('a stream that is still running', () => {
    it('keeps its input across a refresh', async () => {
        const stream = embed();
        await socket(1);
        stream.refresh();
        const again = await socket(2);
        expect(pageKeyIsTaken()).toBe(true);
        expect(again.sent).toEqual([TYPE_KEYCODE]);
        expect(touchModes()).toEqual(['d-pad']);
    });

    it('does not take the keyboard when the box was unticked before it connected', async () => {
        let open = () => {};
        h.decodeGate = new Promise((resolve) => {
            open = resolve;
        });
        const stream = embed();
        await waitFor(() => expect(stream.container.querySelector('.device-view')).not.toBeNull());
        stream.keyboardBox().click();
        open();
        await socket(1);
        expect(pageKeyIsTaken()).toBe(false);
    });

    it('goes back to the touch mode of the toolbar when UHID is switched off', async () => {
        const stream = embed({ deviceKind: 'phone' });
        await socket(1);
        stream.uhidBox().click();
        expect(h.touch.size).toBe(0);
        stream.uhidBox().click();
        expect(touchModes()).toEqual(['touch']);
    });
});
