// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The toolbar's "send text as key presses" button and its dialog, driven through
 * the real toolbox, stream client, keyboard capture and UHID handlers. Only the
 * socket, the player and the pointer handler are faked, so `sent` is every
 * control message and every piece of text the phone would receive.
 */

const h = vi.hoisted(() => ({
    demuxers: [] as Array<{
        sent: unknown[];
        sentBeforeClose?: number;
        fireClose(code: number, reason?: string): void;
        metadata(): void;
    }>,
    /** Answers whether the browser can decode a codec; startStream waits for it before it connects. */
    probe: async (): Promise<boolean> => true,
    /** A piece of text to type, among the control messages in `sent`. */
    TypedText: class {
        constructor(public readonly text: string) {}
    },
    /** The device typing a piece: resolves with the milliseconds it took, once it is through. */
    device: async (_text: string): Promise<number> => 1000,
    /** What the server says in its metadata about long texts; undefined for a server that says nothing. */
    typesLongText: true as boolean | undefined,
    /** What the server answers when it is asked whether the device is busy, and how often it was asked. */
    isBusy: false,
    asked: 0,
    /** A request to end what is being typed. */
    CancelText: class {},
}));

// SVG imports need a bundler; the button title is what we query.
vi.mock('../../../ui/SvgImage', () => ({
    default: {
        Icon: new Proxy({}, { get: (_target, key) => String(key) }),
        create: () => document.createElement('span'),
    },
}));

vi.mock('../../../ScrcpyDemuxer', () => {
    class ScrcpyDemuxer {
        public readonly sent: unknown[] = [];
        private isReady = false;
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
        sendControl(message: unknown): void {
            // As the server does until its control socket to the device is up.
            if (this.isReady) this.sent.push(message);
        }
        private isLost = false;
        private readonly unanswered: Array<(reason: Error) => void> = [];
        typeText(text: string): Promise<number> {
            if (this.isLost || !this.isReady) return Promise.reject(new Error('the connection was lost'));
            this.sent.push(new h.TypedText(text));
            return new Promise((resolve, reject) => {
                this.unanswered.push(reject);
                h.device(text).then(resolve, reject);
            });
        }
        cancelText(): void {
            this.sent.push(new h.CancelText());
            // Before anything else, as the real one does.
            for (const reject of this.unanswered) reject(new Error('stopped'));
        }
        async isDeviceBusy(): Promise<boolean> {
            if (this.isLost) throw new Error('the connection was lost');
            h.asked += 1;
            return h.isBusy;
        }
        private lose(): void {
            this.isLost = true;
            for (const reject of this.unanswered) reject(new Error('the connection was lost'));
        }
        /** How much had been sent when the socket was closed; nothing later would arrive. */
        public sentBeforeClose?: number;
        close(): void {
            this.sentBeforeClose ??= this.sent.length;
            this.lose();
        }
        /** What the server sends once the device takes control messages. */
        metadata(): void {
            this.isReady = true;
            const { typesLongText } = h;
            this.metadataCb?.({ deviceName: 'phone', videoCodec: 'h264', audioCodec: 'disabled', typesLongText });
        }
        /** What the browser's `ws.onclose` would deliver. */
        fireClose(code: number, reason = ''): void {
            this.lose();
            this.disconnectCb?.({ code, reason } as CloseEvent);
        }
    }
    return { ScrcpyDemuxer };
});

vi.mock('../../../interactionHandler/FeaturedInteractionHandler', () => ({
    FeaturedInteractionHandler: class {
        release(): void {}
        setDpadMode(): void {}
    },
}));

vi.mock('../../../player/webCodecsConfig', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../player/webCodecsConfig')>()),
    probeDecodeSupport: () => h.probe(),
}));

import { waitFor } from '../../../../testSupport/waitFor';
import type { ParamsStreamScrcpy } from '../../../../types/ParamsStreamScrcpy';
import { settingsService } from '../../../client/SettingsService';
import type { ControlMessage } from '../../../controlMessage/ControlMessage';
import { KeyCodeControlMessage } from '../../../controlMessage/KeyCodeControlMessage';
import { TextControlMessage } from '../../../controlMessage/TextControlMessage';
import { UhidCreateMessage } from '../../../controlMessage/UhidCreateMessage';
import { UhidDestroyMessage } from '../../../controlMessage/UhidDestroyMessage';
import { UhidInputMessage } from '../../../controlMessage/UhidInputMessage';
import type { BasePlayer } from '../../../player/BasePlayer';
import VideoSettings from '../../../VideoSettings';
import KeyEvent from '../../android/KeyEvent';
import { StreamClientScrcpy } from '../../client/StreamClientScrcpy';
import { keyEvents, MAX_TEXT_LENGTH } from '../../injectText';
import { KeyToCodeMap } from '../../KeyToCodeMap';
import { UhidKeyboardHandler } from '../../UhidKeyboardHandler';

const TITLE = 'send text as key presses';

beforeEach(() => {
    h.demuxers.length = 0;
    h.probe = async () => true;
    h.device = async () => 1000;
    h.typesLongText = true;
    h.isBusy = false;
    h.asked = 0;
    vi.spyOn(settingsService, 'hydrateDevice').mockResolvedValue();
    // As a browser does: opening moves focus into the dialog, closing gives it back.
    let previous: Element | null = null;
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
        previous = document.activeElement;
        this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
        this.removeAttribute('open');
        if (previous instanceof HTMLElement) previous.focus();
    });
});

afterEach(() => {
    for (const stop of running.splice(0)) stop();
    vi.restoreAllMocks();
    document.body.removeAttribute('data-embed-entry');
    document.body.replaceChildren();
});

const running: Array<() => void> = [];

/** Starts a stream and waits for its toolbar, which is there before the socket is. */
async function begin() {
    const videoSettings = new VideoSettings({ bitrate: 8000000, maxFps: 30, iFrameInterval: 2, bounds: null });
    const touchable = document.createElement('canvas');
    const player = {
        getName: () => 'fake',
        supportsScreenshot: false,
        setShowQualityStats: () => undefined,
        on: () => undefined,
        getVideoSettings: () => videoSettings,
        setVideoSettings: () => undefined,
        setParent: () => undefined,
        pause: () => undefined,
        stop: () => undefined,
        setSessionInfo: () => undefined,
        getTouchableElement: () => touchable,
    } as unknown as BasePlayer;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const params = { action: 'stream', udid: 'device-1', hostname: 'localhost', port: 8000, videoCodec: 'h264' };
    const { instance, stop } = StreamClientScrcpy.start(
        params as unknown as ParamsStreamScrcpy,
        player,
        false,
        videoSettings,
        container,
        undefined,
        'phone',
    );
    running.push(stop);
    await waitFor(() => expect(container.querySelector('.control-buttons-list')).toBeTruthy());
    const holder = container.querySelector<HTMLElement>('.control-buttons-list')!;
    return { client: instance, holder, stop };
}

/** A running stream, or with `isReady: false` one whose device has not answered yet. */
async function build({ isReady = true } = {}) {
    const index = h.demuxers.length;
    const stream = await begin();
    // startStream is async; the socket exists, and the keyboard is captured, once it settles.
    await waitFor(() => expect(h.demuxers.length).toBe(index + 1));
    const socket = h.demuxers[index]!;
    if (isReady) socket.metadata();
    return { ...stream, socket, sent: socket.sent as ControlMessage[] };
}

function sendTextButton(holder: HTMLElement): HTMLButtonElement {
    // Its title also says why it is disabled.
    const button = Array.from(holder.querySelectorAll('button')).find((b) => b.title.startsWith(TITLE));
    expect(button, 'the send-text button should be in the toolbar').toBeTruthy();
    return button!;
}

function findDialog(): HTMLDialogElement | null {
    return document.querySelector<HTMLDialogElement>('dialog.send-text-modal[open]');
}

function openDialog(holder: HTMLElement) {
    const opener = sendTextButton(holder);
    opener.focus();
    opener.click();
    const dialog = findDialog();
    expect(dialog, 'clicking should open the send-text modal').toBeTruthy();
    const textarea = dialog!.querySelector('textarea')!;
    textarea.focus();
    const send = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent === 'send')!;
    return { dialog: dialog!, textarea, send, opener };
}

function type(textarea: HTMLTextAreaElement, text: string): void {
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function key(type: 'keydown' | 'keyup', target: Element, code: string, init: KeyboardEventInit = {}): KeyboardEvent {
    const name = code.startsWith('Key') ? code.slice(3).toLowerCase() : code === 'Space' ? ' ' : code;
    const event = new KeyboardEvent(type, { key: name, code, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
}

/** Where a browser would deliver the next key. */
function focused(): Element {
    return document.activeElement ?? document.body;
}

/** Every text sent, a short one through scrcpy or a piece of a long one through the server. */
function texts(sent: unknown[]): string[] {
    return sent.flatMap((m) => {
        if (m instanceof TextControlMessage) return [m.getText()];
        return m instanceof h.TypedText ? [m.text] : [];
    });
}

/** The dialog closes once the device is through with all of the text. */
async function closed(): Promise<void> {
    await waitFor(() => expect(findDialog()).toBeNull());
}

describe('GoogToolBox send-text button', () => {
    it('opens a text box and sends its contents as one inject-text message', async () => {
        const { holder, sent } = await build();
        const { textarea, send } = openDialog(holder);
        textarea.value = 'Hello from a paste box';

        send.click();

        await closed();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toBeInstanceOf(TextControlMessage);
        expect((sent[0] as TextControlMessage).getText()).toBe('Hello from a paste box');
    });

    describe('a 20-character password never goes to the server to type, where a process list or a log could show it', () => {
        // Capitals and signs only, so that it is as many key events as 20 characters without accents can be.
        const PASSWORD = 'QX!R#K$W%Z&N(H)M+T?B';
        const typed = (sent: unknown[]) => sent.filter((m) => m instanceof h.TypedText);

        it.each(['alone', 'to a server that types no long texts'])('%s', async (how) => {
            if (how !== 'alone') h.typesLongText = undefined;
            const { holder, sent } = await build();
            const { textarea, send } = openDialog(holder);
            type(textarea, PASSWORD);
            send.click();
            await closed();
            expect(PASSWORD).toHaveLength(20);
            expect(texts(sent)).toEqual([PASSWORD]);
            expect(typed(sent)).toEqual([]);
        });

        it('right after a long text, and after another password', async () => {
            const { holder, sent } = await build();
            for (const text of ['a'.repeat(300), PASSWORD, PASSWORD]) {
                const { textarea, send } = openDialog(holder);
                type(textarea, text);
                send.click();
                await closed();
            }
            expect(texts(typed(sent)).join('')).toBe('a'.repeat(300));
            expect(texts(sent).slice(-2)).toEqual([PASSWORD, PASSWORD]);
        });

        it('typed into the box of a long text that was stopped', async () => {
            const { holder, sent } = await build();
            const { dialog, textarea, send } = openDialog(holder);
            h.device = () => new Promise(() => undefined);
            type(textarea, 'a'.repeat(300));
            send.click();
            dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
            await waitFor(() => expect(send.disabled).toBe(false));
            const before = typed(sent).length;
            type(textarea, PASSWORD);
            send.click();
            await closed();
            expect(typed(sent)).toHaveLength(before);
            expect(texts(sent).at(-1)).toBe(PASSWORD);
        });
    });

    it('does not send empty text', async () => {
        const { holder, sent } = await build();
        const { send } = openDialog(holder);
        send.click();
        expect(sent).toHaveLength(0);
    });

    it('types a long paste whole and in order, each piece only when the device is through with the last', async () => {
        const { holder, sent } = await build();
        const { textarea, send } = openDialog(holder);
        const text = Array.from({ length: 200 }, (_, i) => `line ${i} é ß\n`).join('');
        // A field that handles 88 key events a second, as the contacts app did.
        let isBusy = false;
        let longest = 0;
        h.device = async (piece) => {
            expect(isBusy, 'nothing may wait in the queue of the device, where it gets too old').toBe(false);
            isBusy = true;
            await new Promise((resolve) => setImmediate(resolve));
            isBusy = false;
            const took = 100 + ([...piece].reduce((sum, c) => sum + keyEvents(c), 0) * 1000) / 88;
            longest = Math.max(longest, took);
            return took;
        };
        type(textarea, text);

        send.click();

        await closed();
        expect(sent.length).toBeGreaterThan(1);
        expect(texts(sent)).toHaveLength(sent.length);
        expect(texts(sent).join('')).toBe(text);
        for (const piece of texts(sent)) expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(300);
        // On the device's clock, not the test's: Android drops a key after ten seconds.
        expect(longest).toBeLessThan(5000);
    });

    it('sends once when the button is clicked again while the dialog fades out', async () => {
        const { holder, sent } = await build();
        const { textarea, send } = openDialog(holder);
        type(textarea, 'once');

        send.click();
        send.click();
        await closed();
        send.click();

        expect(texts(sent)).toEqual(['once']);
    });

    it('says in lowercase what it does, and that new lines and tabs become enter and tab', async () => {
        const { holder } = await build();
        const { dialog, textarea, opener } = openDialog(holder);
        const hint = dialog.querySelector('.send-text-hint')!.textContent!;

        expect(opener.title).toBe(TITLE);
        expect(dialog.querySelector('.modal-title')!.textContent).toBe(TITLE);
        expect(hint).toBe(hint.toLowerCase());
        expect(hint).toContain('new lines and tabs are sent as enter and tab');
        expect(textarea.placeholder).toBe(textarea.placeholder.toLowerCase());
    });
});

describe('keys pressed in the dialog never reach the phone', () => {
    describe.each(['captured keyboard', 'UHID keyboard'])('%s', (mode) => {
        async function open() {
            const built = await build();
            if (mode === 'UHID keyboard') built.client.toggleUhid(true);
            // Control: outside the dialog this mode does forward keys, so the zeros below mean something.
            const before = built.sent.length;
            key('keydown', document.body, 'KeyA');
            key('keyup', document.body, 'KeyA');
            expect(built.sent.length, 'the mode under test should forward keys').toBeGreaterThan(before);
            const dialog = openDialog(built.holder);
            built.sent.length = 0;
            return { ...built, ...dialog };
        }

        it('typing in the box', async () => {
            const { textarea, sent } = await open();
            const down = key('keydown', textarea, 'KeyB');
            key('keyup', textarea, 'KeyB');
            expect(sent).toEqual([]);
            expect(down.defaultPrevented, 'the letter should still be typed').toBe(false);
        });

        it('tab from the box to a button', async () => {
            const { textarea, send, sent } = await open();
            const down = key('keydown', textarea, 'Tab');
            send.focus();
            key('keyup', send, 'Tab');
            expect(sent).toEqual([]);
            expect(down.defaultPrevented, 'focus should still move').toBe(false);
        });

        it('enter on send, which presses the button', async () => {
            const { textarea, send, sent } = await open();
            type(textarea, 'hi');
            send.focus();
            const down = key('keydown', send, 'Enter');
            expect(down.defaultPrevented, 'enter should press the button').toBe(false);
            // A browser clicks the button on keydown, so the dialog may be gone before the key comes up.
            send.click();
            await closed();
            key('keyup', focused(), 'Enter');
            expect(texts(sent)).toEqual(['hi']);
            expect(sent).toHaveLength(1);
        });

        it('space on send, which presses the button', async () => {
            const { textarea, send, sent } = await open();
            type(textarea, 'hi');
            send.focus();
            const down = key('keydown', send, 'Space');
            const up = key('keyup', send, 'Space');
            expect(down.defaultPrevented || up.defaultPrevented, 'space should press the button').toBe(false);
            send.click();
            await closed();
            expect(texts(sent)).toEqual(['hi']);
            expect(sent).toHaveLength(1);
        });

        it('escape, which closes the dialog', async () => {
            const { dialog, textarea, sent } = await open();
            const down = key('keydown', textarea, 'Escape');
            expect(down.defaultPrevented, 'escape should still close the dialog').toBe(false);
            dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
            expect(findDialog()).toBeNull();
            key('keyup', focused(), 'Escape');
            expect(sent).toEqual([]);
        });

        it('any key after a click on the hint, which leaves focus on the dialog itself', async () => {
            const { dialog, sent } = await open();
            expect(dialog.tabIndex).toBe(-1);
            expect(dialog.hasAttribute('tabindex'), 'without it the click would focus the page').toBe(true);
            dialog.focus();
            expect(document.activeElement).toBe(dialog);
            key('keydown', dialog, 'KeyB');
            key('keyup', dialog, 'KeyB');
            expect(sent).toEqual([]);
        });

        it.each([
            ['ctrl', 'ControlLeft', { ctrlKey: true }],
            ['cmd', 'MetaLeft', { metaKey: true }],
        ])('%s+enter, which sends exactly once', async (_name, modifier, init) => {
            const { textarea, opener, sent } = await open();
            type(textarea, 'hi');
            key('keydown', textarea, modifier, init);
            key('keydown', textarea, 'Enter', init);
            await closed();
            expect(document.activeElement, 'control: focus went back to the toolbar').toBe(opener);
            // Held a little too long: the repeat now lands on the toolbar button, and must not press it.
            const repeat = key('keydown', focused(), 'Enter', { ...init, repeat: true });
            expect(repeat.defaultPrevented).toBe(true);
            key('keyup', focused(), 'Enter', init);
            key('keyup', focused(), modifier);
            expect(texts(sent)).toEqual(['hi']);
            expect(sent).toHaveLength(1);
        });

        it('but the next key pressed after it closes does', async () => {
            const { textarea, sent } = await open();
            type(textarea, 'hi');
            key('keydown', textarea, 'Enter', { ctrlKey: true });
            await closed();
            sent.length = 0;
            // The release never came (macOS drops it while cmd is down), so this is a new press.
            key('keydown', focused(), 'Enter');
            key('keyup', focused(), 'Enter');
            expect(sent).toHaveLength(2);
        });
    });
});

describe('a key held down while the dialog opens is released on the phone', () => {
    const EMPTY_REPORT = 'report 0,0,0,0,0,0,0,0';

    async function startIn(mode: string) {
        const built = await build();
        if (mode === 'UHID keyboard') built.client.toggleUhid(true);
        built.sent.length = 0;
        return built;
    }

    /** What the phone was sent, one entry per key event or keyboard report. */
    function events(sent: ControlMessage[]): string[] {
        return sent.map((message) => {
            if (message instanceof KeyCodeControlMessage) {
                return `${message.action === KeyEvent.ACTION_UP ? 'up' : 'down'} ${message.keycode}`;
            }
            // type(1) + id(2) + size(2) + the 8-byte report: modifiers, reserved, up to six keys
            return `report ${Array.from(message.toUint8Array().slice(5)).join(',')}`;
        });
    }

    // Key events reach every stream on the page, and the dialog takes them from all of them.
    describe.each(['UHID keyboard', 'captured keyboard'])('and on a second UHID stream, owner: %s', (ownerMode) => {
        async function startTwo() {
            const owner = await startIn(ownerMode);
            const other = await startIn('UHID keyboard');
            owner.sent.length = 0;
            return { owner, other };
        }

        it.each(['KeyA', 'ShiftLeft'])('%s, let go in the dialog', async (code) => {
            const { owner, other } = await startTwo();
            key('keydown', document.body, code);
            expect(other.sent, 'control: the other phone has the key down').toHaveLength(1);
            other.sent.length = 0;
            owner.sent.length = 0;

            const { textarea } = openDialog(owner.holder);
            expect(events(other.sent)).toEqual([EMPTY_REPORT]);
            expect(owner.sent).toHaveLength(1);

            key('keydown', textarea, code, { repeat: true });
            key('keyup', textarea, code);
            expect(events(other.sent)).toEqual([EMPTY_REPORT]);
            expect(owner.sent).toHaveLength(1);
        });

        it.each(['KeyA', 'ShiftLeft'])('%s, let go after the dialog closed', async (code) => {
            const { owner, other } = await startTwo();
            key('keydown', document.body, code);
            other.sent.length = 0;
            owner.sent.length = 0;

            const { dialog } = openDialog(owner.holder);
            expect(events(other.sent)).toEqual([EMPTY_REPORT]);
            dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
            key('keydown', focused(), code, { repeat: true });
            key('keyup', focused(), code);
            expect(events(other.sent)).toEqual([EMPTY_REPORT]);
            expect(owner.sent).toHaveLength(1);
        });

        it('a key only the other stream was told about', async () => {
            const owner = await startIn(ownerMode);
            owner.client.toggleUhid(false);
            owner.client.setHandleKeyboardEvents(false);
            const other = await startIn('UHID keyboard');
            key('keydown', document.body, 'KeyA');
            other.sent.length = 0;
            owner.sent.length = 0;

            const { dialog } = openDialog(owner.holder);
            dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
            key('keyup', focused(), 'KeyA');

            expect(events(other.sent), 'its real release is swallowed too').toEqual([EMPTY_REPORT]);
            expect(owner.sent).toEqual([]);
        });

        it('but not once its UHID keyboard is detached', async () => {
            const { owner, other } = await startTwo();
            key('keydown', document.body, 'KeyA');
            const attached = UhidKeyboardHandler.attachedCount;
            other.client.toggleUhid(false);
            expect(UhidKeyboardHandler.attachedCount).toBe(attached - 1);
            other.sent.length = 0;

            const { textarea } = openDialog(owner.holder);
            key('keyup', textarea, 'KeyA');
            expect(other.sent).toEqual([]);
        });
    });

    describe.each(['captured keyboard', 'UHID keyboard'])('%s', (mode) => {
        const start = () => startIn(mode);
        const released = mode === 'UHID keyboard' ? [EMPTY_REPORT] : [`up ${KeyToCodeMap.get('KeyA') as number}`];

        it('once, when the key comes up in the dialog', async () => {
            const { holder, sent } = await start();
            key('keydown', document.body, 'KeyA');
            expect(sent, 'control: the phone has the key down').toHaveLength(1);
            sent.length = 0;

            const { textarea } = openDialog(holder);
            expect(events(sent)).toEqual(released);

            key('keydown', textarea, 'KeyA', { repeat: true });
            key('keyup', textarea, 'KeyA');
            expect(events(sent)).toEqual(released);
        });

        it('once, when the key comes up after the dialog closed', async () => {
            const { holder, sent } = await start();
            key('keydown', document.body, 'KeyA');
            sent.length = 0;

            const { dialog } = openDialog(holder);
            dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
            expect(findDialog()).toBeNull();
            key('keydown', focused(), 'KeyA', { repeat: true });
            key('keyup', focused(), 'KeyA');
            expect(events(sent)).toEqual(released);

            // Control: the next press is the phone's again.
            key('keydown', focused(), 'KeyA');
            key('keyup', focused(), 'KeyA');
            expect(sent).toHaveLength(3);
        });

        it('every one of them, modifiers too', async () => {
            const { holder, sent } = await start();
            for (const code of ['ShiftLeft', 'KeyA', 'KeyB']) key('keydown', document.body, code);
            key('keyup', document.body, 'KeyB');
            sent.length = 0;

            openDialog(holder);

            if (mode === 'UHID keyboard') {
                expect(events(sent), 'one empty report releases them all').toEqual(released);
            } else {
                expect(events(sent).sort()).toEqual(
                    ['ShiftLeft', 'KeyA'].map((code) => `up ${KeyToCodeMap.get(code) as number}`).sort(),
                );
            }
        });

        it('once, and the connection of a refresh under the dialog is told nothing of it', async () => {
            const { client, holder, socket, sent } = await start();
            key('keydown', document.body, 'KeyA');
            sent.length = 0;
            const { dialog, textarea } = openDialog(holder);
            client.refreshStream();
            expect(events(sent.slice(0, 1))).toEqual(released);
            socket.fireClose(1000);
            h.demuxers[1]!.metadata();
            const later = h.demuxers[1]!.sent as ControlMessage[];
            // The virtual devices of the new connection.
            expect(later).toHaveLength(mode === 'UHID keyboard' ? 2 : 0);
            later.length = 0;

            // Still held: in the dialog, then on the page once it has closed.
            key('keydown', textarea, 'KeyA', { repeat: true });
            dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
            expect(findDialog()).toBeNull();
            key('keydown', focused(), 'KeyA', { repeat: true });
            key('keyup', focused(), 'KeyA');
            expect(events(later)).toEqual([]);

            // Control: the next press is the phone's, on the new connection.
            key('keydown', focused(), 'KeyA');
            key('keyup', focused(), 'KeyA');
            expect(later).toHaveLength(2);
        });

        it('and nothing is sent when none is held', async () => {
            const { holder, sent } = await start();
            key('keydown', document.body, 'KeyA');
            key('keyup', document.body, 'KeyA');
            sent.length = 0;
            openDialog(holder);
            expect(sent).toEqual([]);
        });
    });

    describe('and a captured key when capture ends', () => {
        const ups = (...codes: string[]) => codes.map((code) => `up ${KeyToCodeMap.get(code) as number}`);
        const box = (holder: HTMLElement, title: string) => {
            const label = holder.querySelector<HTMLLabelElement>(`label[title^="${title}"]`)!;
            return Array.from(holder.querySelectorAll('input')).find((input) => input.id === label.htmlFor)!;
        };
        type Built = Awaited<ReturnType<typeof build>>;
        const endings: Array<[string, (built: Built) => void]> = [
            ['capture is unticked', ({ holder }) => box(holder, 'Capture keyboard').click()],
            ['UHID is ticked', ({ holder }) => box(holder, 'UHID').click()],
            ['the stream is stopped', ({ stop }) => stop()],
            ['the stream is refreshed', ({ client }) => client.refreshStream()],
        ];

        it.each(endings)('once, when %s, and nothing more when it really comes up', async (_name, end) => {
            const built = await build();
            key('keydown', document.body, 'ShiftLeft');
            key('keydown', document.body, 'KeyA');
            built.sent.length = 0;

            end(built);

            const keysSent = (messages: unknown[]) =>
                events((messages as ControlMessage[]).filter((m) => !(m instanceof UhidCreateMessage)));
            expect(keysSent(built.sent)).toEqual(ups('ShiftLeft', 'KeyA'));
            const { sentBeforeClose } = built.socket;
            expect(sentBeforeClose ?? 2, 'before the socket was closed, if it was').toBe(2);

            h.demuxers[1]?.metadata();
            key('keydown', document.body, 'KeyA', { repeat: true });
            key('keyup', document.body, 'KeyA');
            key('keyup', document.body, 'ShiftLeft');
            expect(keysSent(built.sent)).toEqual(ups('ShiftLeft', 'KeyA'));
            expect(keysSent(h.demuxers[1]?.sent ?? [])).toEqual([]);
        });

        it('and nothing more when capture is back on before the key comes up', async () => {
            const { holder, sent } = await build();
            key('keydown', document.body, 'KeyA');
            sent.length = 0;
            box(holder, 'Capture keyboard').click();
            box(holder, 'Capture keyboard').click();
            key('keyup', document.body, 'KeyA');
            expect(events(sent)).toEqual(ups('KeyA'));

            // Control: capture is on again.
            key('keydown', document.body, 'KeyA');
            key('keyup', document.body, 'KeyA');
            expect(sent).toHaveLength(3);
        });

        it('but not on another stream, which still captures', async () => {
            const first = await build();
            const second = await build();
            key('keydown', document.body, 'KeyA');
            first.sent.length = 0;
            second.sent.length = 0;

            box(first.holder, 'Capture keyboard').click();
            expect(events(first.sent)).toEqual(ups('KeyA'));
            expect(events(second.sent)).toEqual([]);

            key('keyup', document.body, 'KeyA');
            expect(events(first.sent)).toEqual(ups('KeyA'));
            expect(events(second.sent)).toEqual(ups('KeyA'));
        });

        it('without failing when the connection is already gone', async () => {
            const { client, stop, socket } = await build();
            key('keydown', document.body, 'KeyA');
            socket.fireClose(1006);
            expect(() => client.refreshStream()).not.toThrow();
            h.demuxers[1]!.metadata();
            key('keydown', document.body, 'KeyB');
            h.demuxers[1]!.fireClose(1006);
            expect(stop).not.toThrow();
        });
    });

    describe('and when the window loses the focus', () => {
        const blur = () => window.dispatchEvent(new Event('blur'));
        const hide = () => {
            const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
            document.dispatchEvent(new Event('visibilitychange'));
            hidden.mockRestore();
        };

        describe.each(['captured keyboard', 'UHID keyboard'])('%s', (mode) => {
            /** The release of these keys: an up message each, or one report with nothing in it. */
            const released = (...codes: string[]) =>
                mode === 'UHID keyboard'
                    ? [EMPTY_REPORT]
                    : codes.map((code) => `up ${KeyToCodeMap.get(code) as number}`);

            it.each([
                ['blur', blur],
                ['a hidden page', hide],
                ['both', () => [hide(), blur()]],
            ])('once, on %s, and nothing stale after the return', async (_name, leave) => {
                const { sent } = await startIn(mode);
                key('keydown', document.body, 'ShiftLeft');
                key('keydown', document.body, 'KeyA');
                sent.length = 0;

                leave();
                expect(events(sent)).toEqual(released('ShiftLeft', 'KeyA'));

                // Back, with shift let go elsewhere and A still down.
                sent.length = 0;
                window.dispatchEvent(new Event('focus'));
                key('keydown', document.body, 'KeyA', { repeat: true });
                key('keyup', document.body, 'KeyA');
                expect(sent).toEqual([]);

                // A new press works at once, and without shift.
                key('keydown', document.body, 'KeyA');
                key('keyup', document.body, 'KeyA');
                expect(events(sent)).toEqual(
                    mode === 'UHID keyboard'
                        ? ['report 0,0,4,0,0,0,0,0', EMPTY_REPORT]
                        : [`down ${KeyToCodeMap.get('KeyA') as number}`, ...released('KeyA')],
                );
            });

            it('with AltGr down, which Windows reports as two keys', async () => {
                const { sent } = await startIn(mode);
                const altGr = ['ControlLeft', 'AltRight'];
                for (const code of altGr) key('keydown', document.body, code);
                expect(sent, 'control').toHaveLength(2);
                sent.length = 0;

                blur();
                expect(events(sent)).toEqual(released(...altGr));

                sent.length = 0;
                for (const code of altGr) key('keyup', document.body, code);
                expect(sent).toEqual([]);
                for (const code of altGr) key('keydown', document.body, code);
                for (const code of altGr) key('keyup', document.body, code);
                expect(sent).toHaveLength(4);
                expect(events(sent).at(-1)).toBe(released('AltRight')[0]);
            });

            it('on every stream that listens, and not on one that no longer does', async () => {
                const first = await startIn(mode);
                const second = await startIn(mode);
                const gone = await startIn(mode);
                key('keydown', document.body, 'ShiftLeft');
                if (mode === 'UHID keyboard') gone.client.toggleUhid(false);
                else gone.client.setHandleKeyboardEvents(false);
                for (const { sent } of [first, second, gone]) sent.length = 0;

                blur();

                expect(events(first.sent)).toEqual(released('ShiftLeft'));
                expect(events(second.sent)).toEqual(released('ShiftLeft'));
                expect(gone.sent).toEqual([]);
            });

            it('and nothing is sent when no key is held', async () => {
                const { sent } = await startIn(mode);
                blur();
                hide();
                key('keydown', document.body, 'KeyA');
                key('keyup', document.body, 'KeyA');
                sent.length = 0;
                blur();
                hide();
                expect(sent).toEqual([]);
            });

            it('and nothing when the page only becomes visible', async () => {
                const { sent } = await startIn(mode);
                key('keydown', document.body, 'KeyA');
                sent.length = 0;
                document.dispatchEvent(new Event('visibilitychange'));
                expect(sent).toEqual([]);
            });

            it('and nothing more with the send text dialog open, which already released them', async () => {
                const { holder, sent } = await startIn(mode);
                key('keydown', document.body, 'KeyA');
                sent.length = 0;
                const { dialog, textarea } = openDialog(holder);
                expect(events(sent)).toEqual(released('KeyA'));

                key('keydown', textarea, 'KeyB');
                blur();
                hide();
                dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
                key('keyup', focused(), 'KeyB');
                key('keyup', focused(), 'KeyA');
                expect(events(sent)).toEqual(released('KeyA'));
            });

            it('leaves no listener behind once the last stream has stopped', async () => {
                const active = new Set<unknown>();
                for (const [target, type] of [
                    [window, 'blur'],
                    [document, 'visibilitychange'],
                ] as const) {
                    const { addEventListener, removeEventListener } = target;
                    vi.spyOn(target, 'addEventListener').mockImplementation((name: string, listener, options) => {
                        if (name === type) active.add(listener);
                        addEventListener.call(target, name, listener as EventListener, options);
                    });
                    vi.spyOn(target, 'removeEventListener').mockImplementation((name: string, listener, options) => {
                        if (name === type) active.delete(listener);
                        removeEventListener.call(target, name, listener as EventListener, options);
                    });
                }
                const first = await startIn(mode);
                const second = await startIn(mode);
                expect(active.size, 'control: they are there while the streams run').toBeGreaterThan(0);

                first.stop();
                key('keydown', document.body, 'KeyA');
                second.sent.length = 0;
                blur();
                expect(events(second.sent), 'the other stream keeps its own').toEqual(released('KeyA'));

                second.stop();
                expect(active.size).toBe(0);
            });
        });
    });
});

describe('text is sent only while the device takes it', () => {
    /** Focuses the button, tells whether a click opens the dialog, and why not. */
    function button(holder: HTMLElement) {
        const { disabled, title } = sendTextButton(holder);
        return { disabled, title };
    }
    const READY = { disabled: false, title: TITLE };
    const NOT_READY = { disabled: true, title: `${TITLE} (not connected)` };

    it('the button waits for the device, and says why', async () => {
        const { client, holder, socket } = await build({ isReady: false });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(button(holder)).toEqual(NOT_READY);
        sendTextButton(holder).click();
        client.openSendText();
        expect(findDialog()).toBeNull();

        socket.metadata();
        expect(button(holder)).toEqual(READY);
        const { textarea, send } = openDialog(holder);
        type(textarea, 'now');
        send.click();
        await closed();
        expect(texts(socket.sent as ControlMessage[])).toEqual(['now']);
    });

    it('the button waits again after a refresh, and is not fooled by the old connection', async () => {
        const { client, holder, socket } = await build();
        client.refreshStream();
        expect(button(holder)).toEqual(NOT_READY);
        socket.metadata();
        expect(button(holder)).toEqual(NOT_READY);
        h.demuxers[1]!.metadata();
        expect(button(holder)).toEqual(READY);
    });

    it('the button waits after a lost connection, until a refresh brings the device back', async () => {
        const { client, holder, socket } = await build();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        socket.fireClose(1006);
        expect(button(holder)).toEqual(NOT_READY);
        client.openSendText();
        expect(findDialog()).toBeNull();

        client.refreshStream();
        expect(button(holder)).toEqual(NOT_READY);
        h.demuxers[1]!.metadata();
        const { textarea, send } = openDialog(holder);
        type(textarea, 'back');
        send.click();
        await closed();
        expect(texts(h.demuxers[1]!.sent as ControlMessage[])).toEqual(['back']);
    });

    it('does not open once the stream is stopping, whatever the socket still says', async () => {
        const { client, stop, socket } = await build();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        stop();
        client.openSendText();
        expect(findDialog()).toBeNull();
        socket.metadata();
        client.openSendText();
        expect(findDialog()).toBeNull();
    });

    describe.each(['refresh', 'lost connection'])('with the dialog open, a %s', (how) => {
        async function interrupted() {
            const built = await build();
            const dialog = openDialog(built.holder);
            type(dialog.textarea, 'still here');
            dialog.send.focus();
            if (how === 'refresh') built.client.refreshStream();
            else built.socket.fireClose(1006);
            return { ...built, ...dialog };
        }

        it('keeps the text and holds back send, by button and by ctrl+enter', async () => {
            const { dialog, textarea, send, sent } = await interrupted();

            expect(findDialog()).toBe(dialog);
            expect(textarea.value).toBe('still here');
            expect(send.disabled).toBe(true);
            const waiting = dialog.querySelector<HTMLElement>('.send-text-waiting')!;
            expect(waiting.hidden).toBe(false);
            // No promise that the stream comes back: the refresh button is behind the dialog.
            expect(waiting.textContent).toBe('not connected. copy your text if you want to keep it.');
            // A disabled button drops the focus, and the page behind would get the next key.
            expect(document.activeElement).toBe(textarea);

            key('keydown', textarea, 'Enter', { ctrlKey: true });
            key('keyup', textarea, 'Enter', { ctrlKey: true });
            expect(findDialog()).toBe(dialog);
            expect(h.demuxers.flatMap((demuxer) => texts(demuxer.sent as ControlMessage[]))).toEqual([]);
            expect(texts(sent)).toEqual([]);
        });

        it('sends it, once, when the device is back', async () => {
            const { client, dialog, send } = await interrupted();
            if (how === 'lost connection') client.refreshStream();
            expect(send.disabled).toBe(true);

            h.demuxers[1]!.metadata();
            expect(send.disabled).toBe(false);
            expect(dialog.querySelector<HTMLElement>('.send-text-waiting')!.hidden).toBe(true);
            send.click();

            await closed();
            expect(texts(h.demuxers[1]!.sent)).toEqual(['still here']);
        });
    });

    it('closes when the stream is stopped, a disconnected one too', async () => {
        const first = await build();
        openDialog(first.holder);
        first.stop();
        expect(findDialog()).toBeNull();

        const second = await build();
        openDialog(second.holder);
        second.socket.fireClose(4005, 'gone');
        second.stop();
        expect(findDialog()).toBeNull();
    });
});

describe('while the text is being typed', () => {
    const LONG = Array.from({ length: 400 }, (_, i) => `${String(i).padStart(4, '0')} `).join('');

    /** A dialog that is typing LONG, on a device that is through with a piece only when `next()` says so. */
    async function typing(mode = 'captured keyboard') {
        const built = await build();
        if (mode === 'UHID keyboard') built.client.toggleUhid(true);
        built.sent.length = 0;
        const answers: Array<(ms: number) => void> = [];
        h.device = () => new Promise((resolve) => answers.push(resolve));
        const opened = openDialog(built.holder);
        type(opened.textarea, LONG);
        opened.send.focus();
        opened.send.click();
        let done = 0;
        /** The device is through with the piece it has; returns all that was sent once the dialog knows. */
        const next = async (ms = 1000) => {
            answers[done++]!(ms);
            await new Promise((resolve) => setImmediate(resolve));
            return texts(built.sent).join('');
        };
        const status = opened.dialog.querySelector<HTMLElement>('.send-text-status')!;
        const button = (name: string) =>
            Array.from(opened.dialog.querySelectorAll('button')).find((b) => b.textContent === name);
        return { ...built, ...opened, next, status, button };
    }
    type Typing = Awaited<ReturnType<typeof typing>>;
    const pressEscape = (dialog: HTMLElement) => dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    const count = (n: number) => `${n.toLocaleString('en-US')} of 2,000 characters`;

    it('says how much has been sent, and never that it arrived', async () => {
        const { sent, next, status, send, textarea } = await typing();
        const first = texts(sent)[0]!;
        expect(status.hidden).toBe(false);
        expect(status.textContent).toBe(`typing… ${count(0)} sent`);
        expect(send.disabled).toBe(true);
        expect(textarea.readOnly).toBe(true);

        const said = [status.textContent];
        await next();
        expect(status.textContent).toBe(`typing… ${count(first.length)} sent`);
        while (findDialog()) {
            await next();
            said.push(status.textContent);
        }
        expect(texts(sent).join('')).toBe(LONG);
        expect(said.join(' ')).not.toMatch(/arriv|deliver|received/);
    });

    it('sends nothing but the text: no message that reads, sets or fills a clipboard', async () => {
        const { sent, next } = await typing();
        while (findDialog()) await next();
        expect(sent.length).toBeGreaterThan(1);
        expect(sent.every((m: unknown) => m instanceof h.TypedText)).toBe(true);
    });

    const stops: Array<[string, (typing: Typing) => void]> = [
        ['the stop button', ({ button }) => button('stop')!.click()],
        ['escape', ({ dialog }) => pressEscape(dialog)],
        ['the × button', ({ dialog }) => [...dialog.querySelectorAll<HTMLElement>('.modal-close')].at(-1)!.click()],
    ];
    it.each(stops)('%s stops it at once, tells the server, and names what is unsure', async (_name, stop) => {
        const dialog = await typing();
        const soFar = texts(dialog.sent)[0]!;
        await dialog.next();
        const { sent, status, textarea, send } = dialog;
        const onItsWay = texts(sent)[1]!;
        expect(texts(sent)).toHaveLength(2);

        // The device never answers for the second piece.
        stop(dialog);
        expect(sent.at(-1)).toBeInstanceOf(h.CancelText);
        await waitFor(() => expect(status.textContent).toMatch(/^stopped/));

        expect(findDialog()).toBe(dialog.dialog);
        expect(texts(sent), 'no third piece').toHaveLength(2);
        expect(status.textContent).toBe(
            `stopped. ${count(soFar.length)} sent. the rest is in the box, ` +
                `but its first ${onItsWay.length} may be on the device already.`,
        );
        expect(textarea.value).toBe(LONG.slice(soFar.length));
        expect(textarea.readOnly).toBe(false);
        expect(send.disabled).toBe(false);
        expect(dialog.button('cancel'), 'the button closes the dialog again').toBeTruthy();

        h.device = async () => 1000;
        sent.length = 0;
        send.click();
        await closed();
        expect(texts(sent).join(''), 'what is in the box').toBe(LONG.slice(soFar.length));
    });

    describe('the stop button', () => {
        /** A click as the mouse makes it: `detail` counts the clicks made in quick succession. */
        const click = (button: HTMLElement, detail: number) =>
            button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));

        it('does not close the dialog on the second click of a double click', async () => {
            const { dialog, sent, status, textarea, button } = await typing();
            const stop = button('stop')!;
            const onItsWay = texts(sent)[0]!;
            click(stop, 1);
            click(stop, 2);
            await waitFor(() => expect(status.textContent).toMatch(/^stopped/));
            // Slower, when the button already says something else.
            click(stop, 2);
            click(stop, 3);

            expect(findDialog()).toBe(dialog);
            expect(textarea.value).toBe(LONG);
            expect(status.textContent).toContain(`its first ${onItsWay.length} may be on the device already`);
        });

        it('stops on one click, and closes on another', async () => {
            const { dialog, status, button } = await typing();
            click(button('stop')!, 1);
            await waitFor(() => expect(status.textContent).toMatch(/^stopped/));
            expect(findDialog()).toBe(dialog);
            click(button('cancel')!, 1);
            expect(findDialog()).toBeNull();
        });

        it.each(['Enter', 'Space'])('works with %s, once to stop and once to close', async (code) => {
            const { dialog, status, button } = await typing();
            for (const [name, isLast] of [
                ['stop', false],
                ['cancel', true],
            ] as const) {
                const target = button(name)!;
                target.focus();
                const down = key('keydown', target, code);
                const up = key('keyup', target, code);
                expect(down.defaultPrevented || up.defaultPrevented, 'the key should press the button').toBe(false);
                // What the browser makes of it: a click that counts none.
                click(target, 0);
                if (!isLast) await waitFor(() => expect(status.textContent).toMatch(/^stopped/));
                expect(findDialog()).toBe(isLast ? null : dialog);
            }
        });

        it.each([
            ['stop', ({ button }: Typing) => button('stop')!],
            ['×', ({ dialog }: Typing) => [...dialog.querySelectorAll<HTMLElement>('.modal-close')].at(-1)!],
        ])('does not close the dialog while enter is held down on %s', async (_name, find) => {
            const typed = await typing();
            const { dialog, status, textarea, sent } = typed;
            const target = find(typed);
            target.focus();
            /** Enter going down on the button, and the click a browser makes of it unless that is prevented. */
            const enter = (repeat: boolean) => {
                const down = key('keydown', target, 'Enter', { repeat });
                if (!down.defaultPrevented) click(target, 0);
                return down.defaultPrevented;
            };
            expect(enter(false), 'a fresh press works').toBe(false);
            await waitFor(() => expect(status.textContent).toMatch(/^stopped/));
            const before = sent.length;

            for (let i = 0; i < 3; i++) enter(true);
            expect(findDialog()).toBe(dialog);
            expect(textarea.value).toBe(LONG);

            // The one click of space comes when it is let go; its repeats make none and are left alone.
            expect(key('keydown', target, 'Space', { repeat: true }).defaultPrevented).toBe(false);
            key('keyup', target, 'Space');

            key('keyup', target, 'Enter');
            expect(enter(false), 'and so does the next one').toBe(false);
            expect(findDialog()).toBeNull();
            // Still held, now over the toolbar: nothing of it is for the phone, as before.
            key('keydown', focused(), 'Enter', { repeat: true });
            key('keyup', focused(), 'Enter');
            expect(sent).toHaveLength(before);
        });

        it('leaves escape as it was: twice closes', async () => {
            const { dialog } = await typing();
            pressEscape(dialog);
            expect(findDialog()).toBe(dialog);
            pressEscape(dialog);
            expect(findDialog()).toBeNull();
        });
    });

    it('closes on a second escape, also one the page is not asked about, and can be opened again', async () => {
        const { dialog, holder, sent, next } = await typing();
        pressEscape(dialog);
        // A browser closes a dialog by itself when escape comes twice without another key or click between.
        dialog.removeAttribute('open');
        dialog.dispatchEvent(new Event('close'));
        await next();
        expect(texts(sent)).toHaveLength(1);
        expect(sent.filter((m: unknown) => m instanceof h.CancelText)).toHaveLength(1);
        const again = openDialog(holder);
        expect(again.dialog).not.toBe(dialog);
        expect(again.textarea.value).toBe('');
    });

    it('is not stopped or closed by a click beside the dialog', async () => {
        const { dialog, sent, next, status } = await typing();
        dialog.dispatchEvent(new Event('pointerdown'));
        dialog.dispatchEvent(new MouseEvent('click'));
        expect(findDialog()).toBe(dialog);
        expect(status.textContent).toMatch(/^typing… /);
        await next();
        expect(texts(sent)).toHaveLength(2);
    });

    it('opens no second dialog', async () => {
        const { client, dialog, next } = await typing();
        client.openSendText();
        expect(document.querySelectorAll('dialog.send-text-modal')).toHaveLength(1);
        await next();
        expect(findDialog()).toBe(dialog);
    });

    it('ends when the stream is stopped', async () => {
        const { stop, socket, sent, next } = await typing();
        stop();
        expect(findDialog()).toBeNull();
        expect(sent.at(-1)).toBeInstanceOf(h.CancelText);
        expect(socket.sentBeforeClose, 'before the socket was closed').toBe(sent.length);
        await next();
        expect(texts(sent)).toHaveLength(1);
    });

    it.each(['refresh', 'lost connection'])(
        'ends on a %s, says what is unsure, and goes on when asked',
        async (how) => {
            const { client, socket, sent, status, textarea, send, dialog, next } = await typing();
            const soFar = texts(sent)[0]!;
            await next();
            const onItsWay = texts(sent)[1]!;
            if (how === 'refresh') client.refreshStream();
            else socket.fireClose(1006);

            await waitFor(() => expect(status.textContent).toMatch(/^stopped/));
            expect(status.textContent).toBe(
                `stopped: the connection was lost. ${count(soFar.length)} sent. the rest is in the box, ` +
                    `but its first ${onItsWay.length} may be on the device already.`,
            );
            expect(textarea.value).toBe(LONG.slice(soFar.length));
            expect(send.disabled).toBe(true);
            expect(dialog.querySelector<HTMLElement>('.send-text-waiting')!.hidden).toBe(false);
            expect(texts(sent)).toHaveLength(2);

            if (how === 'lost connection') client.refreshStream();
            h.device = async () => 1000;
            h.demuxers[1]!.metadata();
            expect(send.disabled).toBe(false);
            send.click();
            await closed();
            expect(texts(h.demuxers[1]!.sent).join('')).toBe(LONG.slice(soFar.length));
        },
    );

    it('stops and says so when the field is too slow to be sure of', async () => {
        const { sent, next, status, textarea } = await typing();
        const both = await next();
        await next(10_000);
        const last = texts(sent)[1]!;
        expect(texts(sent)).toHaveLength(2);
        expect(status.textContent).toBe(
            `stopped: this field is very slow, so some of the last ${last.length} characters may be missing. ` +
                `${count(both.length)} sent. the rest is in the box.`,
        );
        expect(textarea.value).toBe(LONG.slice(both.length));
    });

    it('stops and gives the reason when the device refuses the text', async () => {
        const { holder } = await build();
        h.device = async () => {
            throw new Error('the device did not take it (exit code 1)');
        };
        const { dialog, textarea, send } = openDialog(holder);
        type(textarea, LONG);
        send.click();
        const status = dialog.querySelector<HTMLElement>('.send-text-status')!;
        await waitFor(() => expect(status.textContent).toMatch(/^stopped/));
        expect(status.textContent).toBe(
            `stopped: the device did not take it (exit code 1). ${count(0)} sent. the rest is in the box, ` +
                'but its first 25 may be on the device already.',
        );
        expect(textarea.value).toBe(LONG);
    });

    it.each(['captured keyboard', 'UHID keyboard'])(
        'no key reaches the phone, and a held enter does not press stop: %s',
        async (mode) => {
            const { dialog, sent, next, status } = await typing(mode);
            const inDialog = focused();
            expect(dialog.contains(inDialog), 'a disabled button would drop the focus to the page').toBe(true);
            expect(inDialog.tagName).toBe('TEXTAREA');
            key('keydown', inDialog, 'Enter', { repeat: true });
            key('keyup', inDialog, 'Enter');
            key('keydown', inDialog, 'KeyB');
            key('keyup', inDialog, 'KeyB');
            await next();
            expect(status.textContent).toMatch(/^typing… /);
            expect(focused()).toBe(inDialog);
            expect(sent.every((m: unknown) => m instanceof h.TypedText)).toBe(true);
        },
    );
});

describe('a key held down in the dialog', () => {
    // Let go, or the dialog that closes would swallow the repeats of the next test.
    afterEach(() => {
        for (const code of ['Enter', 'Escape']) key('keyup', focused(), code);
    });

    /** What a browser does with a key going down where the focus is, unless that is prevented. */
    function press(code: 'Enter' | 'Escape', init: KeyboardEventInit = {}): void {
        const target = focused();
        if (key('keydown', target, code, init).defaultPrevented) return;
        if (code === 'Escape') {
            findDialog()?.dispatchEvent(new Event('cancel', { cancelable: true }));
        } else if (target instanceof HTMLButtonElement) {
            target.click();
        } else if (target instanceof HTMLTextAreaElement && !target.readOnly) {
            type(target, `${target.value}\n`);
        }
    }
    /** The repeats of a key that stays down. */
    const hold = (code: 'Enter' | 'Escape', init: KeyboardEventInit = {}) => {
        for (let i = 0; i < 3; i++) press(code, { ...init, repeat: true });
    };
    const statusOf = (dialog: HTMLElement) => dialog.querySelector<HTMLElement>('.send-text-status')!;
    const REFUSED = 'not sent: a longer text is still being typed on the device. try again in a few seconds.';

    /** A dialog with a text in it, on a device that is busy with another one. */
    async function busy() {
        h.isBusy = true;
        const built = await build();
        const opened = openDialog(built.holder);
        type(opened.textarea, 'pass word€');
        const refused = () => waitFor(() => expect(statusOf(opened.dialog).textContent).toBe(REFUSED));
        const isUntouched = () => {
            expect(opened.textarea.value).toBe('pass word€');
            expect(statusOf(opened.dialog).textContent).toBe(REFUSED);
        };
        return { ...built, ...opened, refused, isUntouched };
    }

    it('escape stops the typing once and does not close; pressed anew, it closes', async () => {
        h.device = () => new Promise(() => undefined);
        const { holder, sent } = await build();
        const { dialog, textarea, send } = openDialog(holder);
        const long = 'a'.repeat(300);
        type(textarea, long);
        send.click();

        press('Escape');
        await waitFor(() => expect(statusOf(dialog).textContent).toMatch(/^stopped/));
        hold('Escape');

        expect(findDialog()).toBe(dialog);
        expect(textarea.value).toBe(long);
        expect(sent.filter((m: unknown) => m instanceof h.CancelText)).toHaveLength(1);

        key('keyup', focused(), 'Escape');
        press('Escape');
        expect(findDialog()).toBeNull();
    });

    it('enter on send leaves the text and the reason as they are when the text is refused', async () => {
        const { send, sent, textarea, refused, isUntouched } = await busy();
        send.focus();
        press('Enter');
        expect(focused(), 'control: the repeats land in the box').toBe(textarea);
        await refused();
        hold('Enter');
        isUntouched();

        // The next send types the text and nothing else.
        key('keyup', focused(), 'Enter');
        h.isBusy = false;
        send.focus();
        press('Enter');
        await closed();
        expect(texts(sent)).toEqual(['pass word']);
    });

    it('enter in the box makes new lines, also after it was used on a button', async () => {
        const { textarea, send, refused } = await busy();
        textarea.focus();
        press('Enter');
        hold('Enter');
        expect(textarea.value).toBe('pass word€\n\n\n\n');
        key('keyup', textarea, 'Enter');

        send.focus();
        press('Enter');
        await refused();
        key('keyup', textarea, 'Enter');
        press('Enter');
        hold('Enter');
        expect(textarea.value).toBe('pass word€\n\n\n\n\n\n\n\n');
    });

    it('ctrl+enter sends once, and adds no line when ctrl is let go first', async () => {
        const { textarea, sent, refused, isUntouched } = await busy();
        textarea.focus();
        press('Enter', { ctrlKey: true });
        await refused();
        h.isBusy = false;
        hold('Enter', { ctrlKey: true });
        hold('Enter');
        await new Promise((resolve) => setImmediate(resolve));

        isUntouched();
        expect(h.asked).toBe(1);
        expect(texts(sent)).toEqual([]);
    });

    it('ctrl+enter does not send the rest of a long text that failed', async () => {
        h.device = async () => {
            throw new Error('the device did not take it (exit code 1)');
        };
        const { holder, sent } = await build();
        const { dialog, textarea } = openDialog(holder);
        type(textarea, 'a'.repeat(300));
        press('Enter', { ctrlKey: true });
        await waitFor(() => expect(statusOf(dialog).textContent).toMatch(/^stopped: the device/));
        hold('Enter', { ctrlKey: true });
        expect(texts(sent)).toHaveLength(1);
    });

    it('enter that was down before the dialog opened adds no line to the box', async () => {
        const { holder } = await build();
        const { textarea } = openDialog(holder);
        expect(focused()).toBe(textarea);
        // Only its repeats get here: with the keyboard not captured, it may be what pressed the toolbar's button.
        hold('Enter');
        expect(textarea.value).toBe('');

        key('keyup', textarea, 'Enter');
        press('Enter');
        expect(textarea.value, 'a new press works').toBe('\n');
    });
});

describe('a text the dialog does not take', () => {
    it.each([undefined, false])('is a long one, when the server does not say that it types them: %s', async (says) => {
        h.typesLongText = says;
        const { holder, sent } = await build();
        const { dialog, textarea, send } = openDialog(holder);
        // With a character it would leave out: nothing was sent, so nothing may go from the box.
        const long = `${'a'.repeat(101)}€`;
        type(textarea, long);
        send.click();
        const status = dialog.querySelector<HTMLElement>('.send-text-status')!;
        await waitFor(() => expect(status.textContent).toMatch(/^not sent/));
        const clipboardButton = holder.querySelector<HTMLButtonElement>('button[title^="push host clipboard"]')!;
        expect(status.textContent).toBe(
            'not sent: only short texts can be typed here, up to about 50 characters, fewer with accents. for a longer ' +
                `one, copy it, use the toolbar's "${clipboardButton.title}" button and paste on the device.`,
        );
        expect(status.hidden).toBe(false);
        expect(textarea.value).toBe(long);
        expect(textarea.readOnly).toBe(false);
        const warning = dialog.querySelector<HTMLElement>('.send-text-warning')!;
        expect([warning.hidden, warning.textContent!.includes('€')]).toEqual([false, true]);
        expect(sent).toEqual([]);

        type(textarea, 'a'.repeat(100));
        send.click();
        await closed();
        expect(texts(sent)).toEqual(['a'.repeat(100)]);
        // One that says no still knows whether another viewer's long text is being typed; an older one says nothing.
        expect(h.asked).toBe(says === undefined ? 0 : 1);
    });

    it.each([true, false, undefined])(
        'and the hint speaks of long texts only when they are typed: %s',
        async (says) => {
            h.typesLongText = says;
            const { holder } = await build();
            const hint = openDialog(holder).dialog.querySelector('.send-text-hint')!.textContent!;
            expect(hint).toContain('each character is sent to the device as a key press');
            expect(hint.includes('a long text takes a while')).toBe(says === true);
        },
    );

    it.each([
        ['that types long texts', true],
        ['that does not know the Android version', false],
    ])(
        'is a short one while a longer one is being typed; a moment later it is sent. a server %s',
        async (_name, says) => {
            h.typesLongText = says;
            h.isBusy = true;
            const { holder, sent } = await build();
            const { dialog, textarea, send } = openDialog(holder);
            type(textarea, 'pass word€');
            send.click();
            const status = dialog.querySelector<HTMLElement>('.send-text-status')!;
            await waitFor(() => expect(status.textContent).toMatch(/^not sent/));
            expect(status.textContent).toBe(
                'not sent: a longer text is still being typed on the device. try again in a few seconds.',
            );
            expect(sent).toEqual([]);
            expect(textarea.value).toBe('pass word€');
            expect(dialog.querySelector<HTMLElement>('.send-text-warning')!.hidden).toBe(false);
            expect(send.disabled).toBe(false);

            h.isBusy = false;
            send.click();
            await closed();
            expect(texts(sent)).toEqual(['pass word']);
            expect(h.asked).toBe(2);
        },
    );

    it('is one longer than the limit, and it says so', async () => {
        const { holder, sent } = await build();
        const { dialog, textarea, send } = openDialog(holder);
        const status = dialog.querySelector<HTMLElement>('.send-text-status')!;
        const say = (n: number) => n.toLocaleString('en-US');
        type(textarea, 'a'.repeat(MAX_TEXT_LENGTH + 1));
        expect(status.hidden).toBe(false);
        expect(status.textContent).toBe(
            `too long: ${say(MAX_TEXT_LENGTH + 1)} characters. send at most ${say(MAX_TEXT_LENGTH)} at a time.`,
        );
        expect(send.disabled).toBe(true);
        key('keydown', textarea, 'Enter', { ctrlKey: true });
        expect(sent).toEqual([]);

        type(textarea, 'a'.repeat(MAX_TEXT_LENGTH));
        expect(status.hidden).toBe(true);
        expect(send.disabled).toBe(false);
    });

    it('is one with nothing in it the device has a key for', async () => {
        const { holder, sent } = await build();
        const { dialog, textarea, send } = openDialog(holder);
        type(textarea, '😀');
        send.click();
        expect(sent).toEqual([]);
        expect(findDialog()).toBe(dialog);
        expect(dialog.querySelector<HTMLElement>('.send-text-warning')!.hidden).toBe(false);
    });
});

describe('the dialog on a host page with a stylesheet of its own', () => {
    it('shows although the page hides `.modal`, as Bootstrap and Bulma do', async () => {
        const css = document.createElement('style');
        css.textContent = '.modal { display: none; position: fixed; width: 100%; height: 100%; }';
        document.head.appendChild(css);
        try {
            const control = document.createElement('div');
            control.className = 'modal';
            document.body.appendChild(control);
            expect(getComputedStyle(control).display, 'control: the rule applies').toBe('none');

            const { holder } = await build();
            const { dialog } = openDialog(holder);
            expect(getComputedStyle(dialog).display).not.toBe('none');
            expect(getComputedStyle(dialog).width).not.toBe('100%');
        } finally {
            css.remove();
        }
    });
});

describe('UHID input ends with its stream', () => {
    /** The UHID checkbox, clicked as a user clicks it. */
    function uhidBox(holder: HTMLElement): HTMLInputElement {
        const label = holder.querySelector<HTMLLabelElement>('label[title^="UHID"]')!;
        return Array.from(holder.querySelectorAll('input')).find((input) => input.id === label.htmlFor)!;
    }

    /** Presses a key on the page; true if a stream took it from the browser. */
    function isKeyTaken(): boolean {
        const down = key('keydown', document.body, 'KeyA');
        key('keyup', document.body, 'KeyA');
        return down.defaultPrevented;
    }

    const keyReports = (messages: ControlMessage[]) => messages.filter((m) => m instanceof UhidInputMessage).length;

    it('at once when it is stopped, while the socket can still carry the release', async () => {
        const { holder, stop, socket, sent } = await build();
        uhidBox(holder).click();
        expect(UhidKeyboardHandler.attachedCount).toBe(1);
        key('keydown', document.body, 'KeyA');
        sent.length = 0;

        stop();

        // The socket has not reported its close.
        expect(UhidKeyboardHandler.attachedCount).toBe(0);
        expect(sent.map((m) => m.constructor)).toEqual([UhidInputMessage, UhidDestroyMessage, UhidDestroyMessage]);
        expect(Array.from(sent[0]!.toUint8Array().slice(5)), 'every key up').toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
        expect(socket.sentBeforeClose, 'all of it before the socket was closed').toBe(3);
        expect(isKeyTaken(), 'the page has its keyboard back').toBe(false);

        socket.fireClose(1000);
        expect(sent, 'the close event has nothing left to send').toHaveLength(3);
    });

    it('when it is stopped before it has a socket', async () => {
        // The codec probe is still out. One that fails leaves the stream in the same state for good.
        h.probe = () => new Promise(() => undefined);
        const { holder, stop } = await begin();
        uhidBox(holder).click();
        expect(isKeyTaken(), 'no socket yet: the page keeps its keys').toBe(false);

        stop();

        expect(h.demuxers).toHaveLength(0);
        expect(UhidKeyboardHandler.attachedCount).toBe(0);
        expect(isKeyTaken()).toBe(false);
    });

    it('when its connection is lost', async () => {
        const { holder, socket } = await build();
        uhidBox(holder).click();
        socket.fireClose(1006);
        expect(UhidKeyboardHandler.attachedCount).toBe(0);
        expect(isKeyTaken()).toBe(false);
    });

    it('but not on a refresh, which keeps it on and its box ticked', async () => {
        const { client, holder, socket } = await build();
        uhidBox(holder).click();

        client.refreshStream();
        socket.fireClose(1000);
        h.demuxers[1]!.metadata();

        const sent = h.demuxers[1]!.sent as ControlMessage[];
        expect(sent.map((m) => m.constructor)).toEqual([UhidCreateMessage, UhidCreateMessage]);
        expect(uhidBox(holder).checked).toBe(true);
        expect(isKeyTaken()).toBe(true);
        expect(keyReports(sent)).toBe(2);
    });

    it('and after a lost connection and a refresh it is on again by itself', async () => {
        const { client, holder, socket } = await build();
        uhidBox(holder).click();
        socket.fireClose(1006);
        client.refreshStream();
        h.demuxers[1]!.metadata();
        expect(uhidBox(holder).checked).toBe(true);

        const sent = h.demuxers[1]!.sent as ControlMessage[];
        expect(sent.map((m) => m.constructor)).toEqual([UhidCreateMessage, UhidCreateMessage]);
        expect(isKeyTaken()).toBe(true);
        expect(keyReports(sent)).toBe(2);
    });
});

describe('characters the device has no key for', () => {
    function warning(dialog: HTMLElement): HTMLElement {
        return dialog.querySelector<HTMLElement>('.send-text-warning')!;
    }

    it('names them before sending, points at the clipboard button, and still sends', async () => {
        const { holder, sent } = await build();
        const { dialog, textarea, send } = openDialog(holder);
        expect(warning(dialog).hidden).toBe(true);

        type(textarea, 'costs 5€ — “cheap” 😀');

        expect(warning(dialog).hidden).toBe(false);
        const text = warning(dialog).textContent!;
        for (const character of ['€', '—', '“', '”', '😀']) expect(text).toContain(character);
        const clipboardButton = holder.querySelector<HTMLButtonElement>(
            'button[title="push host clipboard to device"]',
        );
        expect(clipboardButton, 'the button the warning names should exist').toBeTruthy();
        expect(text).toContain(clipboardButton!.title);

        send.click();
        await closed();
        // Left out here, where scrcpy used to leave them out on the device.
        expect(texts(sent)).toEqual(['costs 5  cheap ']);
    });

    it('goes away when they are removed', async () => {
        const { holder } = await build();
        const { dialog, textarea } = openDialog(holder);
        type(textarea, '€');
        expect(warning(dialog).hidden).toBe(false);
        type(textarea, 'é');
        expect(warning(dialog).hidden).toBe(true);
    });

    it('spells out invisible characters and shortens a long list', async () => {
        const { holder } = await build();
        const { dialog, textarea } = openDialog(holder);
        type(textarea, 'a\u00a0b');
        expect(warning(dialog).textContent).toContain('U+00A0');

        type(textarea, 'абвгдежзийклмнопрстуфхцчшщъыьэюя');
        expect(warning(dialog).textContent).toContain('and 12 more');
    });
});

describe('the theme button', () => {
    it('is in the dialog on the app page, and not on the embed page', async () => {
        const app = await build();
        expect(openDialog(app.holder).dialog.querySelector('.theme-toggle')).toBeTruthy();
        app.stop();

        document.body.setAttribute('data-embed-entry', '');
        h.demuxers.length = 0;
        const embed = await build();
        const { dialog } = openDialog(embed.holder);
        expect(dialog.querySelector('.theme-toggle')).toBeNull();
        expect(dialog.querySelector('.modal-close'), 'the close button stays').toBeTruthy();
    });
});

it('control: a captured key is a KeyCodeControlMessage', async () => {
    const { sent } = await build();
    key('keydown', document.body, 'KeyA');
    expect(sent[0]).toBeInstanceOf(KeyCodeControlMessage);
});
