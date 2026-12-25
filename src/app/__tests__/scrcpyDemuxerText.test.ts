// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelId } from '../../common/ChannelId';
import { ScrcpyDemuxer } from '../ScrcpyDemuxer';

/** Text to type goes out on a channel of its own, and each piece is answered once the device is through with it. */

class FakeWebSocket {
    public static readonly CONNECTING = 0;
    public static readonly OPEN = 1;
    public static readonly CLOSED = 3;
    public readyState = FakeWebSocket.OPEN;
    public onmessage: ((ev: MessageEvent) => void) | null = null;
    public onclose: ((ev: CloseEvent) => void) | null = null;
    public sent: Uint8Array[] = [];
    send(data: Uint8Array) {
        this.sent.push(data);
    }
    close() {}
}

let socket: FakeWebSocket;

beforeEach(() => {
    vi.stubGlobal(
        'WebSocket',
        class extends FakeWebSocket {
            constructor() {
                super();
                socket = this;
            }
        },
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const requests = () =>
    socket.sent.map((data) => {
        expect(data[0]).toBe(ChannelId.TEXT);
        return JSON.parse(new TextDecoder().decode(data.subarray(1))) as {
            id: number;
            text: string;
        };
    });

function answer(body: unknown): void {
    const bytes = new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body));
    const raw = new Uint8Array(1 + bytes.length);
    raw[0] = ChannelId.TEXT;
    raw.set(bytes, 1);
    socket.onmessage?.({ data: raw.buffer } as MessageEvent);
}

describe('ScrcpyDemuxer text channel', () => {
    it('sends the text and resolves with the time the device took', async () => {
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        const typed = demuxer.typeText('café\n"%s"');
        const [request] = requests();
        expect(request!.text).toBe('café\n"%s"');

        answer({ id: request!.id, elapsedMs: 1234 });

        expect(await typed).toBe(1234);
    });

    it('gives each piece its own answer, in whatever order they come', async () => {
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        const first = demuxer.typeText('one');
        const second = demuxer.typeText('two');
        const [a, b] = requests();
        expect(a!.id).not.toBe(b!.id);

        answer({ id: b!.id, elapsedMs: 2 });
        answer({ id: a!.id, elapsedMs: 1 });

        expect(await Promise.all([first, second])).toEqual([1, 2]);
    });

    it('rejects with the reason the server gives', async () => {
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        const typed = demuxer.typeText('x');
        answer({ id: requests()[0]!.id, error: 'the device refused it' });
        await expect(typed).rejects.toThrow('the device refused it');
    });

    it('asks whether the device is busy, without a word of the text', async () => {
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        const busy = demuxer.isDeviceBusy();
        const free = demuxer.isDeviceBusy();
        const [a, b] = requests();
        expect(a).toEqual({ id: a!.id, isBusy: true });
        answer({ id: a!.id, busy: true });
        answer({ id: b!.id, busy: false });
        expect(await Promise.all([busy, free])).toEqual([true, false]);

        const lost = demuxer.isDeviceBusy();
        socket.onclose?.({ code: 1006 } as CloseEvent);
        await expect(lost).rejects.toThrow('the connection was lost');
    });

    it('asks the server to cancel, and does not wait for it to say so', async () => {
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        const typed = demuxer.typeText('x');
        demuxer.cancelText();
        await expect(typed).rejects.toThrow('stopped');
        expect(requests().at(-1)).toEqual({ cancel: true });
        socket.readyState = FakeWebSocket.CLOSED;
        expect(() => demuxer.cancelText()).not.toThrow();
        expect(socket.sent).toHaveLength(2);
    });

    it.each([
        ['the connection ends', () => socket.onclose?.({ code: 1006 } as CloseEvent)],
        ['it is closed from here', (demuxer: ScrcpyDemuxer) => demuxer.close()],
    ])('rejects what has no answer yet when %s', async (_name, end) => {
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        const typed = demuxer.typeText('x');
        end(demuxer);
        await expect(typed).rejects.toThrow('the connection was lost');
    });

    it('rejects at once, and sends nothing, without a connection', async () => {
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        socket.readyState = FakeWebSocket.CLOSED;
        await expect(demuxer.typeText('x')).rejects.toThrow('the connection was lost');
        expect(socket.sent).toEqual([]);
    });

    it('is not upset by an answer nobody waits for, or one it cannot read', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const demuxer = new ScrcpyDemuxer('ws://localhost/stream');
        const typed = demuxer.typeText('x');
        const { id } = requests()[0]!;
        expect(() => {
            answer({ id: id + 1, elapsedMs: 5 });
            answer('not json');
        }).not.toThrow();
        answer({ id, elapsedMs: 7 });
        expect(await typed).toBe(7);
        vi.restoreAllMocks();
    });
});
