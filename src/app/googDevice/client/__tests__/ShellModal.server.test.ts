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
    /** Why the server has no node-pty, when it has none. */
    missing: undefined as string | undefined,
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
    getNodePty: () =>
        fake.missing ? { available: false, reason: fake.missing } : { available: true, pty: { spawn: fake.spawn } },
}));

import { ChannelCode } from '../../../../common/ChannelCode';
import { Multiplexer } from '../../../../packages/multiplexer/Multiplexer';
import { AdbDaemonManager } from '../../../../server/AdbDaemonManager';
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

    await openWindow();
    await waitFor(() => expect(fake.spawn).toHaveBeenCalledTimes(1));
});

/** Open a shell window and give it a size, which makes it ask for its shell. */
async function openWindow(): Promise<void> {
    fake.resizeCallbacks.length = 0;
    modal = new ShellModal('serial-1', 'Pixel', {});
    await waitFor(() => expect(fake.resizeCallbacks).toHaveLength(1));
    // The last one: a window that has closed stays in the page while it fades out.
    const container = [...document.querySelectorAll<HTMLElement>('dialog.shell-modal .terminal-container')].at(-1)!;
    Object.defineProperty(container, 'clientWidth', { value: 800 });
    Object.defineProperty(container, 'clientHeight', { value: 600 });
    fake.resizeCallbacks[0]!();
}

/** What the window says in the place of its terminal. */
function messages(): Array<string | null> {
    return Array.from(document.querySelectorAll('dialog.shell-modal .shell-modal-error'), (el) => el.textContent);
}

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
    fake.missing = undefined;
    document.body.replaceChildren();
});

describe('the shell window, once the server has closed its shell', () => {
    /** The window logs the end of its shell, and deals with it in the same turn. */
    async function shellClosed(): Promise<void> {
        const end = expect.stringContaining('Connection closed');
        await waitFor(() => expect(console.log).toHaveBeenCalledWith('[ShellModal]', end));
    }

    it('says why when the shell was refused before it started, as while adb is stopped', async () => {
        modal.close();
        fake.spawn.mockClear();
        vi.mocked(console.log).mockClear();
        const allowAdb = AdbDaemonManager.keepStopped();
        try {
            await openWindow();
            await shellClosed();
        } finally {
            allowAdb();
        }

        expect(fake.spawn).not.toHaveBeenCalled();
        expect(messages()).toEqual(['adb is stopped while the server shuts down or an update replaces files']);
    });

    it.each<[string, () => void, string]>([
        [
            'node-pty is missing',
            () => {
                fake.missing = 'no-seed-package';
            },
            'the shell cannot start: node-pty not available: no-seed-package',
        ],
        [
            'the terminal cannot be created, without quoting the error',
            () =>
                fake.spawn.mockImplementation(() => {
                    throw new Error('cannot run serial-1');
                }),
            "the shell cannot start; the server's log says more",
        ],
    ])('says why when %s', async (_what, breakIt, message) => {
        modal.close();
        vi.mocked(console.log).mockClear();
        breakIt();
        await openWindow();
        await shellClosed();

        expect(messages()).toEqual([message]);
    });

    // A shell ends with the code of its last command, so an ordinary `exit` can bring any code.
    it.each([0, 1, 127])('says nothing when the shell ended by itself with code %i', async (exitCode) => {
        for (const listener of exitListeners) listener({ exitCode });
        await shellClosed();

        expect(messages()).toEqual([]);
        expect(document.querySelectorAll('dialog.shell-modal')).toHaveLength(1);
    });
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
