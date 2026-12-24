// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the shell window tells the server about its size. The modal, its
 * ResizeObserver callback and the messages are the shipped ones; xterm (jsdom
 * has no canvas), the channel and ResizeObserver itself are stand-ins.
 */

const fake = vi.hoisted(() => ({
    sockets: new Map<string, unknown>(),
    resizeCallbacks: [] as Array<() => void>,
    size: { rows: 24, cols: 80 },
}));

vi.mock('@xterm/xterm', () => ({
    Terminal: class {
        loadAddon(): void {}
        open(): void {}
        focus(): void {}
        dispose(): void {}
    },
}));
vi.mock('@xterm/addon-attach', () => ({ AttachAddon: class {} }));
vi.mock('@xterm/addon-fit', () => ({
    FitAddon: class {
        fit(): void {}
        proposeDimensions(): { rows: number; cols: number } {
            return { ...fake.size };
        }
    },
}));
vi.mock('../../../client/ManagerClient', () => ({ ManagerClient: { sockets: fake.sockets } }));
vi.mock('../multiplexConnection', () => ({ buildMultiplexUrl: () => 'ws://shell.test/' }));

import { ShellModal } from '../ShellModal';

class FakeChannel extends EventTarget {
    public readonly OPEN = 1;
    public readyState = 1;
    public readonly send = vi.fn();
    public readonly close = vi.fn();
}

let channel: FakeChannel;
let modal: ShellModal;

beforeEach(() => {
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    fake.resizeCallbacks.length = 0;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            constructor(cb: () => void) {
                fake.resizeCallbacks.push(cb);
            }
            observe(): void {}
            disconnect(): void {}
        },
    );
    channel = new FakeChannel();
    fake.sockets.set('ws://shell.test/', { createChannel: () => channel, ws: { url: 'ws://shell.test/' } });

    modal = new ShellModal('serial-1', 'Pixel', {});
    channel.dispatchEvent(new Event('open'));
    const container = document.querySelector('dialog.shell-modal .terminal-container') as HTMLElement;
    Object.defineProperty(container, 'clientWidth', { value: 800 });
    Object.defineProperty(container, 'clientHeight', { value: 600 });
});

afterEach(() => {
    modal.close();
    vi.unstubAllGlobals();
    fake.sockets.clear();
    document.body.replaceChildren();
});

/** The container was laid out so that this many rows and columns fit. */
function layOut(rows: number, cols: number): void {
    fake.size = { rows, cols };
    fake.resizeCallbacks[0]!();
}

function sent(): Array<{ type: string; rows: number; cols: number }> {
    return channel.send.mock.calls.map(([text]) => {
        const { type, rows, cols } = JSON.parse(text as string).data;
        return { type, rows, cols };
    });
}

describe('ShellModal resize messages', () => {
    it('sends a resize only when the rows or the columns changed', () => {
        layOut(24, 80);
        layOut(24, 80);
        expect(sent(), 'the start message already carried this size').toEqual([{ type: 'start', rows: 24, cols: 80 }]);

        layOut(24, 100);
        layOut(24, 100);
        layOut(30, 100);
        layOut(30, 100);
        layOut(24, 80);

        expect(sent().slice(1)).toEqual([
            { type: 'resize', rows: 24, cols: 100 },
            { type: 'resize', rows: 30, cols: 100 },
            { type: 'resize', rows: 24, cols: 80 },
        ]);
    });

    it('shows the terminal with no warning about resizing', () => {
        const dialog = document.querySelector('dialog.shell-modal') as HTMLDialogElement;

        expect(dialog.querySelector('.terminal-container')).not.toBeNull();
        expect(dialog.textContent).not.toContain('resizing the browser window');
    });
});
