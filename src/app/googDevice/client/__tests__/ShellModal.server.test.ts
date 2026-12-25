// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../../../testSupport/waitFor';

/**
 * The shell window against the real server side: ShellModal, a multiplexer at
 * each end of a socket pair, and RemoteShell. Stand-ins: xterm (jsdom has no
 * canvas), ResizeObserver, and the pseudo-terminal, which would run adb.
 */

const fake = vi.hoisted(() => ({
    sockets: new Map<string, unknown>(),
    resizeCallbacks: [] as Array<() => void>,
    spawn: vi.fn(),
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
            return { rows: 24, cols: 80 };
        }
    },
}));
vi.mock('../../../client/ManagerClient', () => ({ ManagerClient: { sockets: fake.sockets } }));
vi.mock('../multiplexConnection', () => ({ buildMultiplexUrl: () => 'ws://shell.test/' }));
vi.mock('../../../../server/Logger', () => {
    const log = { info() {}, warn() {}, error() {}, debug() {} };
    return { Logger: { for: () => log } };
});
vi.mock('../../../../server/Config', () => ({ Config: { getInstance: () => ({ adbPath: 'adb' }) } }));
vi.mock('../../../../server/NodePtyResolver', () => ({
    getNodePty: () => ({ available: true, pty: { spawn: fake.spawn } }),
}));

import { ChannelCode } from '../../../../common/ChannelCode';
import { Multiplexer } from '../../../../packages/multiplexer/Multiplexer';
import { RemoteShell } from '../../../../server/goog-device/mw/RemoteShell';
import { ShellModal } from '../ShellModal';

/**
 * One end of an in-memory socket. What it sends arrives later, as on a network:
 * the window has closed its channel by the time an answer comes.
 */
class SocketEnd extends EventTarget {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public binaryType = 'arraybuffer';
    public readonly url = 'ws://shell.test/';
    public peer?: SocketEnd;

    send(data: Uint8Array): void {
        const message = new MessageEvent('message', { data: data.slice().buffer });
        setTimeout(() => {
            if (this.peer?.readyState === this.OPEN) this.peer.dispatchEvent(message);
        }, 0);
    }

    close(): void {
        this.drop();
        this.peer?.drop();
    }

    drop(): void {
        if (this.readyState === this.CLOSED) return;
        this.readyState = this.CLOSED;
        this.dispatchEvent(new CloseEvent('close', { code: 1006 }));
    }
}

let browser: SocketEnd;
let modal: ShellModal;
let exitListeners: Array<(event: { exitCode: number }) => void>;
const kill = vi.fn();
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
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
    kill.mockReset();
    exitListeners = [];
    fake.spawn.mockReset().mockReturnValue({
        kill,
        write() {},
        resize() {},
        onData() {},
        onExit(listener: (typeof exitListeners)[number]) {
            exitListeners.push(listener);
        },
    });

    browser = new SocketEnd();
    const server = new SocketEnd();
    browser.peer = server;
    server.peer = browser;
    Multiplexer.wrap(server as unknown as WebSocket).on('channel', ({ channel }) => {
        RemoteShell.processChannel(channel, ChannelCode.SHEL);
    });
    fake.sockets.set('ws://shell.test/', Multiplexer.wrap(browser as unknown as WebSocket));

    modal = new ShellModal('serial-1', 'Pixel', {});
    await waitFor(() => expect(fake.resizeCallbacks).toHaveLength(1));
    const container = document.querySelector('dialog.shell-modal .terminal-container') as HTMLElement;
    Object.defineProperty(container, 'clientWidth', { value: 800 });
    Object.defineProperty(container, 'clientHeight', { value: 600 });
    fake.resizeCallbacks[0]!();
    await waitFor(() => expect(fake.spawn).toHaveBeenCalledTimes(1));
});

/** Let everything on its way arrive, and the answers to it: each hop takes one turn of the timers. */
async function settle(): Promise<void> {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
    modal.close();
    browser.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fake.sockets.clear();
    document.body.replaceChildren();
});

describe('closing the shell window', () => {
    it('ends the terminal on the server, with no message for a channel that is gone', async () => {
        modal.close();
        await settle();

        expect(kill).toHaveBeenCalledTimes(1);
        expect(consoleError).not.toHaveBeenCalled();
    });

    it('ends the terminal when the page goes away without closing it', async () => {
        browser.close();
        await settle();

        expect(kill).toHaveBeenCalledTimes(1);
        expect(consoleError).not.toHaveBeenCalled();
    });

    it('stays quiet after the shell has ended by itself', async () => {
        for (const listener of exitListeners) listener({ exitCode: 0 });
        await settle();
        kill.mockClear();

        modal.close();
        await settle();

        expect(kill).not.toHaveBeenCalled();
        expect(consoleError).not.toHaveBeenCalled();
    });
});
