import '@xterm/xterm/css/xterm.css';
import { AttachAddon } from '@xterm/addon-attach';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { ChannelCode } from '../../../common/ChannelCode';
import { SHELL_FAILED } from '../../../common/ShellCloseCode';
import { Multiplexer } from '../../../packages/multiplexer/Multiplexer';
import type { MessageXtermClient } from '../../../types/MessageXtermClient';
import { ManagerClient } from '../../client/ManagerClient';
import { ShellCloseConfirmModal } from '../../client/ShellCloseConfirmModal';
import { Modal } from '../../ui/Modal';
import { buildMultiplexUrl } from './multiplexConnection';

const TAG = '[ShellModal]';

// "could not reach 10.0.0.5:8000 (code 1006)": the host and port the socket
// dialled, plus the close code (and reason) when a close event reported one.
function describeUnreachable(socketUrl: string, event?: CloseEvent): string {
    const { hostname, port, protocol } = new URL(socketUrl);
    const target = `${hostname}:${port || (protocol === 'wss:' ? '443' : '80')}`;
    let detail = '';
    if (event?.code) {
        detail = event.reason ? ` (code ${event.code}: ${event.reason})` : ` (code ${event.code})`;
    }
    return `could not reach ${target}${detail}`;
}

export class ShellModal extends Modal {
    private term?: Terminal | undefined;
    private fitAddon?: FitAddon | undefined;
    private ws?: Multiplexer | undefined;
    private resizeObserver?: ResizeObserver | undefined;
    private shellStarted = false;
    /** The size the server was last told, by the start message or a resize. */
    private sentSize?: { rows: number; cols: number } | undefined;
    private readonly udid: string;
    private readonly params: {
        hostname?: string | undefined;
        port?: number | undefined;
        secure?: boolean | undefined;
        pathname?: string | undefined;
    };

    constructor(
        udid: string,
        deviceName: string,
        params: {
            hostname?: string | undefined;
            port?: number | undefined;
            secure?: boolean | undefined;
            pathname?: string | undefined;
        },
    ) {
        super({ title: deviceName });

        // Add shell-modal class for sizing overrides
        this.dialog.classList.add('shell-modal');

        // Store instance fields after super()
        this.udid = udid;
        this.params = params;

        // Get the terminal container created by buildBody
        const terminalContainer = this.bodyEl.querySelector('.terminal-container') as HTMLElement;

        // Start connection
        this.connect(terminalContainer);
    }

    protected buildBody(container: HTMLElement): void {
        const terminalContainer = document.createElement('div');
        terminalContainer.className = 'terminal-container';
        container.appendChild(terminalContainer);
    }

    protected override onEscapeKey(_event: Event): void {
        // no-op: Escape is a terminal key
    }

    protected override onBackdropClick(_event: MouseEvent): void {
        // no-op: protect session from accidental dismissal
    }

    protected override onCloseButtonClick(): void {
        if (!this.shellStarted) {
            this.close();
            return;
        }
        // A child of this modal: if the shell modal closes some other way first,
        // the confirm closes with it and the answer reads false.
        this.askChild(() => ShellCloseConfirmModal.confirm(), false).then((confirmed) => {
            if (confirmed) this.close();
        });
    }

    protected override onBeforeClose(): void {
        // The server ends the shell when its channel closes. A `stop` message first
        // would make it close the channel too, and that answer finds none here.
        if (this.ws && this.ws.readyState === this.ws.OPEN) {
            this.ws.close();
        }
        this.ws = undefined;

        // Dispose terminal
        if (this.term) {
            this.term.dispose();
            this.term = undefined;
        }
        this.fitAddon = undefined;

        // Stop observing resize
        this.resizeObserver?.disconnect();
        this.resizeObserver = undefined;
    }

    private buildWebSocketUrl(): string {
        const { hostname, port, secure, pathname } = this.params;
        return buildMultiplexUrl({ hostname, port, secure, pathname });
    }

    // buildMultiplexUrl throws on a malformed device hostname/port; show a
    // friendly inline message and close instead of letting the throw abort the
    // modal open with an uncaught error. Mirrors ConnectModal's onError UI.
    private showConnectError(err: unknown): void {
        console.error('[ShellModal]', err);
        this.showMessage(`connection failed: ${err instanceof Error ? err.message : String(err)}`);
        // Close after 4s (long enough to read, short enough not to feel stuck).
        this.closeAfter(4000);
    }

    /** Text in the place of the terminal. */
    private showMessage(text: string): void {
        const errorEl = document.createElement('div');
        errorEl.className = 'shell-modal-error';
        errorEl.textContent = text;
        errorEl.style.cssText =
            'padding: 24px; color: #f06c75; font-family: monospace; font-size: 14px; text-align: center;';
        this.bodyEl.innerHTML = '';
        this.bodyEl.appendChild(errorEl);
    }

    private connect(terminalContainer: HTMLElement): void {
        let url: string;
        try {
            url = this.buildWebSocketUrl();
        } catch (err) {
            this.showConnectError(err);
            return;
        }

        // Get or create a multiplexer for this URL
        let multiplexer = ManagerClient.sockets.get(url);
        if (!multiplexer) {
            const ws = new WebSocket(url);
            ws.addEventListener('close', () => {
                ManagerClient.sockets.delete(url);
            });
            const newMultiplexer = Multiplexer.wrap(ws);
            newMultiplexer.on('empty', () => {
                newMultiplexer.close();
            });
            ManagerClient.sockets.set(url, newMultiplexer);
            multiplexer = newMultiplexer;
        }

        // Create a channel for the shell
        const channelData = new TextEncoder().encode(ChannelCode.SHEL);
        const channel = multiplexer.createChannel(channelData);
        this.ws = channel;
        // The socket actually dialled, which names the host in the message.
        const socketUrl = multiplexer.ws.url || url;

        // A host that does not answer never opens the channel: the shared
        // socket fails and the multiplexer passes its error and close on to
        // every channel. Report that once, and only while this channel is
        // still the modal's (onBeforeClose clears this.ws on a deliberate close).
        let opened = false;
        let failed = false;
        const failBeforeOpen = (event?: CloseEvent): void => {
            if (opened || failed || this.ws !== channel) {
                return;
            }
            failed = true;
            this.showConnectError(describeUnreachable(socketUrl, event));
        };

        channel.addEventListener('open', () => {
            opened = true;
            this.initTerminal(terminalContainer);
        });

        // A browser follows a failed socket's error with its close, which
        // carries the code; wait a tick for it before reporting without one.
        channel.addEventListener('error', () => {
            setTimeout(() => failBeforeOpen(), 0);
        });

        channel.addEventListener('close', (event: CloseEvent) => {
            console.log(TAG, `Connection closed: ${event.reason}`);
            if (!opened) {
                failBeforeOpen(event);
                return;
            }
            // Nothing runs any more, so × has nothing to ask. The observer goes
            // first: for a shell that has not started, a resize starts one.
            this.resizeObserver?.disconnect();
            this.resizeObserver = undefined;
            this.fitAddon = undefined;
            this.shellStarted = false;
            if (this.term) {
                this.term.dispose();
                this.term = undefined;
            }
            if (event.code === SHELL_FAILED) {
                this.showMessage(event.reason);
            }
        });
    }

    private initTerminal(container: HTMLElement): void {
        if (!this.ws) {
            return;
        }
        this.term = new Terminal();
        this.term.loadAddon(new AttachAddon(this.ws));
        this.fitAddon = new FitAddon();
        this.term.loadAddon(this.fitAddon);
        this.term.open(container);

        // FitAddon requires the container to have real pixel dimensions.
        // In a dynamically created modal, the container may not be laid out
        // yet when open() is called. ResizeObserver fires when the container
        // actually gets dimensions, and on every subsequent resize.
        this.resizeObserver = new ResizeObserver(() => {
            if (!this.fitAddon || !container.clientWidth || !container.clientHeight) return;
            this.fitAddon.fit();
            if (!this.shellStarted) {
                this.shellStarted = true;
                this.term?.focus();
                this.startShell();
            } else {
                this.sendResize();
            }
        });
        this.resizeObserver.observe(container);
    }

    private startShell(): void {
        if (!this.ws || this.ws.readyState !== this.ws.OPEN || !this.fitAddon) {
            return;
        }
        const dims = this.fitAddon.proposeDimensions();
        const rows = dims?.rows ?? 24;
        const cols = dims?.cols ?? 80;
        const message: MessageXtermClient = {
            id: 1,
            type: 'shell',
            data: {
                type: 'start',
                rows,
                cols,
                udid: this.udid,
            },
        };
        this.ws.send(JSON.stringify(message));
        this.sentSize = { rows, cols };
    }

    private sendResize(): void {
        if (!this.ws || this.ws.readyState !== this.ws.OPEN || !this.fitAddon) return;
        const dims = this.fitAddon.proposeDimensions();
        if (!dims) return;
        const { rows, cols } = dims;
        // The container can change by a few pixels and still fit the same rows and columns.
        if (rows === this.sentSize?.rows && cols === this.sentSize?.cols) return;
        const message: MessageXtermClient = {
            id: 1,
            type: 'shell',
            data: {
                type: 'resize',
                rows,
                cols,
                udid: this.udid,
            },
        };
        this.ws.send(JSON.stringify(message));
        this.sentSize = { rows, cols };
    }
}
