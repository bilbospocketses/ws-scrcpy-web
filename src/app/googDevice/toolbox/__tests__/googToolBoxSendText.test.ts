// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// SVG imports need a bundler; the button title is what we query.
vi.mock('../../../ui/SvgImage', () => ({
    default: {
        Icon: new Proxy({}, { get: (_target, key) => String(key) }),
        create: () => document.createElement('span'),
    },
}));

import type { ControlMessage } from '../../../controlMessage/ControlMessage';
import { TextControlMessage } from '../../../controlMessage/TextControlMessage';
import type { BasePlayer } from '../../../player/BasePlayer';
import type { StreamClientScrcpy } from '../../client/StreamClientScrcpy';
import { GoogToolBox } from '../GoogToolBox';

beforeEach(() => {
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.querySelectorAll('dialog').forEach((d) => {
        d.remove();
    });
});

function build() {
    const sent: ControlMessage[] = [];
    const client = {
        sendMessage: (m: ControlMessage) => sent.push(m),
        setHandleKeyboardEvents: () => undefined,
        toggleUhid: () => undefined,
        setDpadMode: () => undefined,
        refreshStream: () => undefined,
        getDeviceName: () => 'device',
    } as unknown as StreamClientScrcpy;
    const player = {
        getName: () => 'fake',
        supportsScreenshot: false,
        setShowQualityStats: () => undefined,
    } as unknown as BasePlayer;
    const holder = GoogToolBox.createToolBox('device-1', player, client, 'phone').getHolderElement();
    return { holder, sent };
}

describe('GoogToolBox send-text button', () => {
    it('opens a text box and sends its contents as one inject-text message', () => {
        const { holder, sent } = build();
        const button = holder.querySelector<HTMLButtonElement>('button[title="Send text as key presses"]');
        expect(button, 'the send-text button should be in the toolbar').toBeTruthy();

        button!.click();

        const dialog = document.querySelector<HTMLDialogElement>('dialog.send-text-modal');
        expect(dialog, 'clicking should open the send-text modal').toBeTruthy();
        const textarea = dialog!.querySelector<HTMLTextAreaElement>('textarea')!;
        textarea.value = 'Hello from a paste box';

        const send = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent === 'send');
        send!.click();

        expect(sent).toHaveLength(1);
        expect(sent[0]).toBeInstanceOf(TextControlMessage);
        expect((sent[0] as TextControlMessage).getText()).toBe('Hello from a paste box');
    });

    it('does not send empty text', () => {
        const { holder, sent } = build();
        holder.querySelector<HTMLButtonElement>('button[title="Send text as key presses"]')!.click();
        const dialog = document.querySelector<HTMLDialogElement>('dialog.send-text-modal')!;
        const send = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'send');
        send!.click();
        expect(sent).toHaveLength(0);
    });
});
