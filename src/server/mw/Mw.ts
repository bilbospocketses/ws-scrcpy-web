import type * as http from 'http';
import type WS from 'ws';
import type { Multiplexer } from '../../packages/multiplexer/Multiplexer';
import type { Message } from '../../types/Message';
import { giveUpConnection, messageBytes } from '../services/connectionGuard';

export type RequestParameters = {
    request: http.IncomingMessage;
    url: URL;
    action: string;
};

export interface MwFactory {
    processRequest(ws: WS, params: RequestParameters): Mw | undefined;
    processChannel(ws: Multiplexer, code: string, data?: ArrayBuffer): Mw | undefined;
}

export abstract class Mw {
    protected name = 'Mw';

    public static processChannel(_ws: Multiplexer, _code: string, _data?: ArrayBuffer): Mw | undefined {
        return;
    }

    public static processRequest(_ws: WS, _params: RequestParameters): Mw | undefined {
        return;
    }

    protected constructor(protected readonly ws: WS | Multiplexer) {
        // @ts-expect-error WS | Multiplexer union: both support addEventListener, TS can't unify the signatures
        this.ws.addEventListener('message', (event: WS.MessageEvent) => {
            const answer: unknown = this.onSocketMessage(event);
            // What it throws reaches the guard of the connection by itself; what it rejects does not.
            if (answer instanceof Promise) {
                answer.catch((error) => giveUpConnection(this.ws, error, messageBytes(event.data)));
            }
        });
        // @ts-expect-error WS | Multiplexer union: both support addEventListener, TS can't unify the signatures
        this.ws.addEventListener('close', this.onSocketClose.bind(this));
    }

    /** Throw or reject only for a message that cannot be read: it closes the whole connection. */
    protected abstract onSocketMessage(event: WS.MessageEvent): void | Promise<void>;

    protected sendMessage = (data: Message): void => {
        if (this.ws.readyState !== this.ws.OPEN) {
            return;
        }
        this.ws.send(JSON.stringify(data));
    };

    protected onSocketClose(): void {
        this.release();
    }

    public release(): void {
        const { readyState, CLOSED, CLOSING } = this.ws;
        if (readyState !== CLOSED && readyState !== CLOSING) {
            this.ws.close();
        }
    }
}
