import { describe, expect, it } from 'vitest';
import { TypedEmitter } from '../../../common/TypedEmitter';
import { Message } from '../Message';
import { MessageType } from '../MessageType';
import { Multiplexer } from '../Multiplexer';

/** A socket whose message event hands on what a listener throws, so that a test can see it. */
class FakeSocket extends TypedEmitter<WebSocketEventMap> {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public binaryType = 'arraybuffer';
    public sent = 0;
    send(): void {
        this.sent++;
    }
    receive(data: unknown): void {
        this.dispatchEvent(new MessageEvent('message', { data }));
    }
}

describe('Multiplexer, a message it cannot read', () => {
    it.each<[string, unknown]>([
        ['text', 'text'],
        ['an empty message', new ArrayBuffer(0)],
        ['a message of an unknown type', Message.createBuffer(77 as MessageType, 1).buffer],
    ])('throws for %s, and reads the next one as usual', (_name, data) => {
        const socket = new FakeSocket();
        const channel = Multiplexer.wrap(socket as unknown as WebSocket).createChannel(new Uint8Array(0));
        const received: string[] = [];
        channel.addEventListener('message', (event) => received.push(event.data));

        expect(() => socket.receive(data)).toThrow();
        socket.receive(Message.createBuffer(MessageType.RawStringData, channel.id, Buffer.from('next')).buffer);

        expect(received).toEqual(['next']);
    });
});
