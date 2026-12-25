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
        sentInTime?: number;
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
        /** How many of them went out before the socket closed. */
        public sentInTime?: number;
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
        /** The browser reports a close asked for, too, and any close once. */
        close(): void {
            this.fireClose(1005);
        }
        fireClose(code: number): void {
            if (this.sentInTime !== undefined) return;
            this.sentInTime = this.sent.length;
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
import { parseEmbedParams } from '../../../public/embed-entry';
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

const { TYPE_KEYCODE, TYPE_UHID_CREATE, TYPE_UHID_DESTROY, TYPE_UHID_INPUT } = ControlMessage;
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

/** Start a stream whose probe stays out until the returned `answer` is called. */
async function embedDuringProbe() {
    let answer = () => {};
    h.decodeGate = new Promise((resolve) => {
        answer = resolve;
    });
    const stream = embed();
    await waitFor(() => expect(stream.container.querySelector('.device-view')).not.toBeNull());
    return { stream, answer: () => answer() };
}

/**
 * UHID has the input of this new connection: keys are the stream's from the
 * socket on, the devices are created once the server takes messages, and a key
 * arrives once.
 */
async function expectUhidOn(connection: Awaited<ReturnType<typeof socket>>) {
    expect(pageKeyIsTaken(document.body, 'F5')).toBe(true);
    expect(connection.sent, 'nothing before the metadata, when the server drops it').toEqual([]);
    connection.fireMetadata();
    expect(connection.sent).toEqual([TYPE_UHID_CREATE, TYPE_UHID_CREATE]);
    connection.sent.length = 0;
    expect(pageKeyIsTaken()).toBe(true);
    expect(connection.sent).toEqual([TYPE_UHID_INPUT]);
    expect(h.touch.size).toBe(0);
}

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

    it('brings UHID back by itself, with its devices created on the new connection', async () => {
        const stream = embed();
        const live = await socket(1);
        live.fireMetadata();
        stream.uhidBox().click();
        expect(live.sent).toEqual([TYPE_UHID_CREATE, TYPE_UHID_CREATE]);
        expect(pageKeyIsTaken()).toBe(true);
        live.fireClose(1000);
        expect(pageKeyIsTaken()).toBe(false);

        stream.refresh();
        await expectUhidOn(await socket(2));
        expect(stream.uhidBox().checked).toBe(true);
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
        const { stream, answer } = await embedDuringProbe();
        stream.keyboardBox().click();
        answer();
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

describe('UHID input on a new connection', () => {
    it('is on once the stream connects, when its box was ticked while the probe was out', async () => {
        const { stream, answer } = await embedDuringProbe();
        stream.uhidBox().click();
        expect(pageKeyIsTaken(), 'no socket yet: the page keeps its keys').toBe(false);
        answer();
        await expectUhidOn(await socket(1));
    });

    it('stays on through Refresh while the stream runs', async () => {
        const stream = embed();
        (await socket(1)).fireMetadata();
        stream.uhidBox().click();
        stream.refresh();
        await expectUhidOn(await socket(2));
    });

    it('is on after Refresh when its box was ticked on the ended stream', async () => {
        const stream = embed();
        const live = await socket(1);
        live.fireMetadata();
        live.fireClose(1000);
        stream.uhidBox().click();
        expect(pageKeyIsTaken()).toBe(false);
        expect(live.sent).toEqual([]);
        stream.refresh();
        await expectUhidOn(await socket(2));
    });

    it('creates no device when its box is unticked again before the metadata', async () => {
        const stream = embed();
        const live = await socket(1);
        stream.uhidBox().click();
        stream.uhidBox().click();
        live.fireMetadata();
        expect(live.sent).toEqual([]);
        expect(touchModes()).toEqual(['d-pad']);
    });

    it('creates its devices again on every metadata message, and attaches nothing twice', async () => {
        const stream = embed();
        const live = await socket(1);
        live.fireMetadata();
        stream.uhidBox().click();
        live.sent.length = 0;
        live.fireMetadata();
        expect(live.sent).toEqual([TYPE_UHID_CREATE, TYPE_UHID_CREATE]);
        live.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(live.sent).toEqual([TYPE_UHID_INPUT]);

        stream.uhidBox().click();
        live.fireMetadata();
        live.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(live.sent).toEqual([TYPE_KEYCODE]);
        expect(h.touch.size).toBe(1);
    });

    it('is not created again by a change of the keyboard box', async () => {
        const stream = embed();
        const live = await socket(1);
        live.fireMetadata();
        stream.uhidBox().click();
        live.sent.length = 0;
        stream.keyboardBox().click();
        stream.keyboardBox().click();
        expect(live.sent).toEqual([]);
    });

    it('takes nothing when the stream is stopped before its socket opens', async () => {
        const { stream, answer } = await embedDuringProbe();
        stream.uhidBox().click();
        expect(pageKeyIsTaken()).toBe(false);
        stream.handle.stop();
        expect(pageKeyIsTaken()).toBe(false);
        answer();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(h.sockets).toHaveLength(0);
        expect(pageKeyIsTaken()).toBe(false);
    });

    it.each([
        ['Refresh', (stream: ReturnType<typeof embed>) => stream.refresh()],
        ['stop()', (stream: ReturnType<typeof embed>) => stream.handle.stop()],
    ])('removes its devices, and so lets go of a held key, before %s closes the socket', async (_what, close) => {
        const stream = embed();
        const live = await socket(1);
        live.fireMetadata();
        stream.uhidBox().click();
        expect(pageKeyIsTaken()).toBe(true);
        live.sent.length = 0;
        close(stream);
        expect(live.sent.filter((type) => type === TYPE_UHID_DESTROY)).toHaveLength(2);
        expect(live.sentInTime, 'all of it while the socket was open').toBe(live.sent.length);
    });

    it('leaves the input of another stream alone', async () => {
        const stream = embed();
        (await socket(1)).fireMetadata();
        embed();
        const other = await socket(2);
        other.fireMetadata();
        stream.uhidBox().click();
        stream.refresh();
        const again = await socket(3);
        again.fireMetadata();
        again.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(again.sent).toEqual([TYPE_UHID_INPUT]);
        expect(other.sent).toEqual([TYPE_KEYCODE]);
        expect(touchModes()).toEqual(['d-pad']);
    });
});

describe('while Refresh connects', () => {
    // F5 would reload the page, and Enter would press the focused Refresh button again.
    it.each([
        ['a running stream', false, false],
        ['a running stream with UHID on', false, true],
        ['an ended stream', true, false],
        ['an ended stream with UHID on', true, true],
    ])('no key of %s reaches the page', async (_what, hasEnded, uhid) => {
        const stream = embed();
        const live = await socket(1);
        live.fireMetadata();
        if (uhid) stream.uhidBox().click();
        if (hasEnded) live.fireClose(1006);
        stream.refresh();
        expect(h.sockets).toHaveLength(2);
        expect(pageKeyIsTaken(document.body, 'F5')).toBe(true);
        expect(pageKeyIsTaken(document.body, 'Enter')).toBe(true);
    });
});

describe('a page that asks for no keyboard capture', () => {
    it.each([
        ['startStream', { keyboard: false }],
        ['embed.html', parseEmbedParams(new URLSearchParams('device=device-1&keyboard=false')).options],
    ])('keeps every key, through %s', async (_what, options) => {
        const stream = embed(options);
        const live = await socket(1);
        live.fireMetadata();
        expect(pageKeyIsTaken()).toBe(false);
        expect(stream.keyboardBox().checked).toBe(false);
        // Touch is not the keyboard.
        expect(h.touch.size).toBe(1);

        stream.refresh();
        expect(pageKeyIsTaken()).toBe(false);
        (await socket(2)).fireClose(1006);
        stream.refresh();
        (await socket(3)).fireMetadata();
        expect(pageKeyIsTaken()).toBe(false);

        stream.uhidBox().click();
        stream.uhidBox().click();
        expect(pageKeyIsTaken()).toBe(false);
        expect(h.sockets.flatMap((s) => s.sent)).not.toContain(TYPE_KEYCODE);
    });

    it('can still switch it on with the box', async () => {
        const stream = embed({ keyboard: false });
        const live = await socket(1);
        stream.keyboardBox().click();
        expect(stream.keyboardBox().checked).toBe(true);
        expect(pageKeyIsTaken()).toBe(true);
        expect(live.sent).toEqual([TYPE_KEYCODE]);
    });

    it.each([[undefined], [true]])('and one that asks for %s gets it, box ticked', async (keyboard) => {
        const stream = embed({ keyboard });
        await socket(1);
        expect(stream.keyboardBox().checked).toBe(true);
        expect(pageKeyIsTaken()).toBe(true);
    });
});

describe('switching UHID off on a running stream', () => {
    it('gives the keyboard back to the stream when its box is ticked', async () => {
        const stream = embed();
        const live = await socket(1);
        stream.uhidBox().click();
        stream.uhidBox().click();
        live.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(live.sent).toEqual([TYPE_KEYCODE]);
    });

    it('leaves it to the page when the box was unticked, also while UHID was on', async () => {
        const stream = embed();
        await socket(1);
        stream.uhidBox().click();
        stream.keyboardBox().click();
        stream.uhidBox().click();
        expect(pageKeyIsTaken()).toBe(false);
    });

    it('sends a key once when the keyboard box is ticked while UHID is on', async () => {
        const stream = embed({ keyboard: false });
        const live = await socket(1);
        live.fireMetadata();
        stream.uhidBox().click();
        stream.keyboardBox().click();
        live.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(live.sent).toEqual([TYPE_UHID_INPUT]);
        stream.uhidBox().click();
        live.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(live.sent).toEqual([TYPE_KEYCODE]);
    });
});

describe('the container of a stream that Refresh revived', () => {
    const ACTIVE = 'data-ws-scrcpy-active';

    it.each(ENDS)('is in use again, after %s', async (_what, code) => {
        const onError = vi.fn();
        const onDisconnect = vi.fn();
        const stream = embed({ onError, onDisconnect });
        const calls = () => onError.mock.calls.length + onDisconnect.mock.calls.length;
        (await socket(1)).fireClose(code);
        expect(stream.container.hasAttribute(ACTIVE)).toBe(false);
        stream.refresh();
        const again = await socket(2);
        expect(stream.container.hasAttribute(ACTIVE)).toBe(true);
        expect(() => startStream(stream.container, 'device-1')).toThrow(/already has an active stream/);
        again.fireMetadata();
        expect(stream.handle.isConnected).toBe(true);
        expect(calls()).toBe(1);

        // It ends like the first time: one callback, and the container is free.
        again.fireClose(code);
        expect(calls()).toBe(2);
        expect(stream.handle.isConnected).toBe(false);
        expect(stream.container.hasAttribute(ACTIVE)).toBe(false);
        startStream(stream.container, 'device-1', { codec: 'h264' });
        await socket(3);
        expect(stream.container.querySelectorAll('.device-view')).toHaveLength(1);
        expect(calls()).toBe(2);
    });

    it('is free after stop(), which reports the end once', async () => {
        const onDisconnect = vi.fn();
        const stream = embed({ onDisconnect });
        (await socket(1)).fireClose(1000);
        stream.refresh();
        await socket(2);
        expect(stream.container.hasAttribute(ACTIVE)).toBe(true);
        stream.handle.stop();
        expect(onDisconnect).toHaveBeenCalledTimes(2);
        expect(stream.container.hasAttribute(ACTIVE)).toBe(false);
        expect(stream.container.childElementCount).toBe(0);
        expect(pageKeyIsTaken()).toBe(false);
    });

    it('stays with another stream that has started there: Refresh does nothing and says so', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const stream = embed();
        const old = await socket(1);
        const refresh = stream.container.querySelector<HTMLButtonElement>('button[title="Refresh stream"]')!;
        old.fireClose(1000);
        startStream(stream.container, 'device-1', { codec: 'h264' });
        const other = await socket(2);
        warn.mockClear();

        refresh.click();
        expect(h.sockets).toHaveLength(2);
        expect(warn).toHaveBeenCalledOnce();
        expect(warn.mock.calls[0]!.join(' ')).toMatch(/not refreshing.*another/i);
        expect(stream.container.hasAttribute(ACTIVE)).toBe(true);
        expect(stream.container.querySelectorAll('.device-view')).toHaveLength(1);
        old.sent.length = 0;
        expect(pageKeyIsTaken()).toBe(true);
        expect(old.sent).toEqual([]);
        expect(other.sent).toEqual([TYPE_KEYCODE]);
    });

    it('stays with a stream another copy of the library has started there', async () => {
        // Two bundles on one page share the mark on the container and nothing else.
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const stream = embed();
        (await socket(1)).fireClose(1000);
        stream.container.setAttribute(ACTIVE, '1');
        warn.mockClear();
        stream.refresh();
        expect(h.sockets).toHaveLength(1);
        expect(warn).toHaveBeenCalledOnce();
        expect(pageKeyIsTaken()).toBe(false);
        stream.handle.stop();
        expect(stream.container.hasAttribute(ACTIVE)).toBe(true);
    });
});
