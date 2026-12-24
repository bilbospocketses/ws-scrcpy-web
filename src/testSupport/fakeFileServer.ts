import { CommandControlMessage, FilePushState } from '../app/controlMessage/CommandControlMessage';
import { ChannelCode } from '../common/ChannelCode';
import { Multiplexer } from '../packages/multiplexer/Multiplexer';
import type { FakeFileDevice } from './fakeFileDevice';

/** One end of a socket whose two ends are both in the test. Messages arrive later, in order, as on a real one. */
class LinkedSocket extends EventTarget {
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;
    binaryType = 'blob';
    readyState = 0;
    other?: LinkedSocket;

    constructor(readonly url: string) {
        super();
    }

    send(data: Uint8Array | ArrayBuffer): void {
        if (this.readyState !== this.OPEN) throw new Error('InvalidStateError');
        const copy = new Uint8Array(data).slice().buffer;
        queueMicrotask(() => {
            if (this.other?.readyState === 1) this.other.dispatchEvent(new MessageEvent('message', { data: copy }));
        });
    }

    close(code = 1000, reason = ''): void {
        if (this.readyState >= this.CLOSING) return;
        const connecting = this.readyState === this.CONNECTING;
        this.readyState = this.CLOSING;
        // A socket closed before it has opened never opens, and reports 1006.
        queueMicrotask(() => this.end(connecting ? 1006 : code, reason));
    }

    /** The connection is gone, at both ends. */
    end(code: number, reason = '', wasClean = code !== 1006): void {
        for (const socket of [this, this.other]) {
            if (!socket || socket.readyState === socket.CLOSED) continue;
            socket.readyState = socket.CLOSED;
            socket.dispatchEvent(new CloseEvent('close', { code, reason, wasClean }));
        }
    }
}

/** A file on its way to the device, as the server's FilePushReader takes it. */
export class FakeUpload {
    private static lastId = 0;
    path = '';
    finished = false;
    private readonly id = ++FakeUpload.lastId;
    private held: (() => void) | undefined;

    constructor(
        /** The file channel it came over. */
        readonly on: Multiplexer,
        private readonly channel: Multiplexer,
        /** Leave the answer to this step waiting for `resume`. */
        private holdAt: FilePushState | undefined,
    ) {
        channel.addEventListener('message', (event) => {
            const { state, fileName } = CommandControlMessage.pushFileCommandFromData(new Uint8Array(event.data));
            if (state === FilePushState.START) this.path = fileName as string;
            const answer = (): void => this.answer(state);
            if (state === this.holdAt) this.held = answer;
            else answer();
        });
    }

    isHeld(): boolean {
        return this.held !== undefined;
    }

    resume(): void {
        this.holdAt = undefined;
        this.held?.();
        this.held = undefined;
    }

    /** As the server refuses one: by its close code alone. */
    refuse(status: number, reason?: string): void {
        this.channel.close(4000 - status, reason);
    }

    private answer(state: FilePushState): void {
        const isNew = state === FilePushState.NEW;
        this.channel.send(new Uint8Array([this.id >> 8, this.id & 0xff, isNew ? 1 : 0]));
        if (state === FilePushState.FINISH) {
            this.finished = true;
            this.channel.close();
        }
    }
}

/**
 * The server's side of the file browser, from the socket up: the real
 * multiplexer at both ends, with a `FakeFileDevice` behind it. Stub the global
 * `WebSocket` with its `WebSocket`. For jsdom tests.
 */
export class FakeFileServer {
    /** Every socket the page has opened. */
    readonly sockets: LinkedSocket[] = [];
    /** Every file channel the page has opened, seen from the server. */
    readonly fileChannels: Multiplexer[] = [];
    readonly uploads: FakeUpload[] = [];
    /** For uploads that start from now on. */
    holdUploadsAt: FilePushState | undefined;
    /** The server is down: a new connection fails, as in a browser, with an error and a close. */
    down = false;
    readonly WebSocket: new (
        url: string,
    ) => LinkedSocket;

    constructor(private readonly device: FakeFileDevice) {
        const accept = (socket: LinkedSocket): void => this.accept(socket);
        this.WebSocket = class extends LinkedSocket {
            constructor(url: string) {
                super(url);
                accept(this);
            }
        };
    }

    /** The file channels still open. */
    openChannels(): Multiplexer[] {
        return this.fileChannels.filter((channel) => channel.readyState === channel.OPEN);
    }

    /** End the page's latest connection. */
    drop(code = 1006): void {
        this.sockets.at(-1)?.end(code);
    }

    private accept(client: LinkedSocket): void {
        this.sockets.push(client);
        const server = new LinkedSocket(client.url);
        client.other = server;
        server.other = client;
        // A task and not a microtask: a real handshake takes longer than the code that asked for it.
        setTimeout(() => {
            if (client.readyState !== client.CONNECTING) return;
            if (this.down) {
                client.readyState = client.CLOSED;
                client.dispatchEvent(new Event('error'));
                client.dispatchEvent(new CloseEvent('close', { code: 1006, wasClean: false }));
                return;
            }
            server.readyState = server.OPEN;
            Multiplexer.wrap(server as unknown as WebSocket).on('channel', ({ channel, data }) => {
                // The page's other channels, the device list's say, only keep the socket busy.
                if (!new TextDecoder().decode(data).startsWith(ChannelCode.FSLS)) return;
                this.fileChannels.push(channel);
                channel.on('channel', (command) => this.command(channel, command.channel, command.data));
            });
            client.readyState = client.OPEN;
            client.dispatchEvent(new Event('open'));
        }, 0);
    }

    private command(on: Multiplexer, channel: Multiplexer, data: ArrayBuffer): void {
        const payload = new Uint8Array(data);
        if (new TextDecoder().decode(payload.subarray(0, 4)) === 'SEND') {
            this.uploads.push(new FakeUpload(on, channel, this.holdUploadsAt));
            return;
        }
        const answers = this.device.createChannel(payload);
        answers.addEventListener('message', (event) => {
            if (channel.readyState === channel.OPEN) channel.send((event as MessageEvent).data);
        });
        answers.addEventListener('close', (event) => {
            const { code, reason } = event as CloseEvent;
            channel.close(code, reason);
        });
    }
}
