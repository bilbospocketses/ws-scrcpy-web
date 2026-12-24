// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The toolbar's "send text as key presses" button and its dialog, driven through
 * the real toolbox, stream client, keyboard capture and UHID handlers. Only the
 * socket, the player and the pointer handler are faked, so `sent` is every
 * control message the phone would receive.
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
        /** How much had been sent when the socket was closed; nothing later would arrive. */
        public sentBeforeClose?: number;
        close(): void {
            this.sentBeforeClose ??= this.sent.length;
        }
        /** What the server sends once the device takes control messages. */
        metadata(): void {
            this.isReady = true;
            this.metadataCb?.({ deviceName: 'phone', videoCodec: 'h264', audioCodec: 'disabled' });
        }
        /** What the browser's `ws.onclose` would deliver. */
        fireClose(code: number, reason = ''): void {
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
import { KeyToCodeMap } from '../../KeyToCodeMap';
import { UhidKeyboardHandler } from '../../UhidKeyboardHandler';

const TITLE = 'send text as key presses';

beforeEach(() => {
    h.demuxers.length = 0;
    h.probe = async () => true;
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

function texts(sent: ControlMessage[]): string[] {
    return sent.filter((m) => m instanceof TextControlMessage).map((m) => (m as TextControlMessage).getText());
}

describe('GoogToolBox send-text button', () => {
    it('opens a text box and sends its contents as one inject-text message', async () => {
        const { holder, sent } = await build();
        const { textarea, send } = openDialog(holder);
        textarea.value = 'Hello from a paste box';

        send.click();

        expect(sent).toHaveLength(1);
        expect(sent[0]).toBeInstanceOf(TextControlMessage);
        expect((sent[0] as TextControlMessage).getText()).toBe('Hello from a paste box');
    });

    it('does not send empty text', async () => {
        const { holder, sent } = await build();
        const { send } = openDialog(holder);
        send.click();
        expect(sent).toHaveLength(0);
    });

    it('sends a long paste as ordered messages of at most 300 bytes', async () => {
        const { holder, sent } = await build();
        const { textarea, send } = openDialog(holder);
        const text = Array.from({ length: 200 }, (_, i) => `line ${i} é 😀\n`).join('');
        type(textarea, text);

        send.click();

        expect(sent.length).toBeGreaterThan(1);
        expect(texts(sent)).toHaveLength(sent.length);
        expect(texts(sent).join('')).toBe(text);
        for (const piece of texts(sent)) expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(300);
    });

    it('sends once when the button is clicked again while the dialog fades out', async () => {
        const { holder, sent } = await build();
        const { textarea, send } = openDialog(holder);
        type(textarea, 'once');

        send.click();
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
            // A browser clicks the button on keydown, so the dialog is gone before the key comes up.
            send.click();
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
            expect(findDialog()).toBeNull();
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

            expect(texts(h.demuxers[1]!.sent as ControlMessage[])).toEqual(['still here']);
            expect(findDialog()).toBeNull();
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
        expect(isKeyTaken(), 'control: the stream has the keyboard').toBe(true);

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

        expect(uhidBox(holder).checked).toBe(true);
        expect(isKeyTaken()).toBe(true);
        expect(keyReports(h.demuxers[1]!.sent as ControlMessage[])).toBe(2);
    });

    it('and after a lost connection and a refresh, unticking and ticking the box turns it on again', async () => {
        const { client, holder, socket } = await build();
        uhidBox(holder).click();
        socket.fireClose(1006);
        client.refreshStream();
        h.demuxers[1]!.metadata();
        expect(uhidBox(holder).checked).toBe(true);
        expect(isKeyTaken()).toBe(false);

        uhidBox(holder).click();
        uhidBox(holder).click();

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
        expect(texts(sent)).toEqual(['costs 5€ — “cheap” 😀']);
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
