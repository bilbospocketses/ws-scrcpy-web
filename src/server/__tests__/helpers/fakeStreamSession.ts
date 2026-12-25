import { EventEmitter } from 'events';
import { type Mock, vi } from 'vitest';
import { AUDIO_DISABLED } from '../../../common/ScrcpyCodec';

/**
 * The two ends of a real ScrcpyConnection, faked at the socket: the browser's
 * WebSocket, and the three device sockets scrcpy-server opens. The connection
 * itself, its metadata parsing and its frame reading stay real.
 */

export class FakeWs extends EventEmitter {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public bufferedAmount = 0;
    public close = vi.fn((_code?: number, _reason?: string) => {
        this.readyState = this.CLOSING;
    });
    public send: Mock<(message: Buffer) => void> = vi.fn();
    public terminate: Mock<() => void> = vi.fn();
    addEventListener(type: string, listener: (...args: unknown[]) => void): void {
        this.on(type, listener);
    }
    /** The browser going away, as ws reports it. */
    browserLeaves(): void {
        this.readyState = this.CLOSED;
        this.emit('close');
    }
}

/**
 * A device socket. Bytes fed before anyone listens wait for the first 'data'
 * listener, and bytes fed while it is paused for resume(), as on a real one.
 */
export class FakeDeviceSocket extends EventEmitter {
    public destroyed = false;
    /** Every control message the server wrote, by type byte. */
    public readonly writes: number[] = [];
    public onWrite?: () => void;
    private waiting: Buffer[] = [];
    private paused = false;

    constructor() {
        super();
        this.on('newListener', (event) => {
            if (event === 'data') queueMicrotask(() => this.flush());
        });
    }

    feed(bytes: Buffer): void {
        this.waiting.push(bytes);
        this.flush();
    }

    private flush(): void {
        while (!this.paused && this.waiting.length > 0 && this.listenerCount('data') > 0) {
            this.emit('data', this.waiting.shift()!);
        }
    }

    pause(): void {
        this.paused = true;
    }

    resume(): void {
        this.paused = false;
        queueMicrotask(() => this.flush());
    }

    unshift(bytes: Buffer): void {
        this.waiting.unshift(bytes);
    }

    destroy(): void {
        this.destroyed = true;
    }

    write(bytes: Buffer): boolean {
        this.writes.push(bytes[0]!);
        this.onWrite?.();
        return true;
    }
}

/** The 80 bytes a scrcpy v4+ video socket opens with: name, codec id, session packet. */
export function videoMetadata(codecId: number): Buffer {
    const meta = Buffer.alloc(80);
    meta.write('Fake Phone', 0, 'utf-8');
    meta.writeUInt32BE(codecId, 64);
    meta.writeUInt32BE(0x80000000, 68);
    meta.writeUInt32BE(1080, 72);
    meta.writeUInt32BE(2400, 76);
    return meta;
}

/** The audio socket's opening bytes for a session with audio off. */
export function audioOffMetadata(): Buffer {
    const meta = Buffer.alloc(4);
    meta.writeUInt32BE(AUDIO_DISABLED, 0);
    return meta;
}

const FLAGS = { config: 1n << 62n, keyframe: 1n << 61n, frame: 0n } as const;

/** One media packet as scrcpy-server frames it. */
export function mediaPacket(kind: keyof typeof FLAGS): Buffer {
    const packet = Buffer.alloc(16);
    packet.writeBigUInt64BE(FLAGS[kind] | 1n, 0);
    packet.writeUInt32BE(4, 8);
    return packet;
}
