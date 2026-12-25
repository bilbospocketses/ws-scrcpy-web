import type WS from 'ws';
import { Multiplexer } from '../../packages/multiplexer/Multiplexer';
import { Logger } from '../Logger';

const log = Logger.for('Connection');

/** The close code for a connection that sent a message the server cannot read or handle. */
const UNREADABLE_MESSAGE = 4400;

/** Connections given up here: closed and logged once, and none of their messages is read any more. */
const givenUp = new WeakSet<object>();

/** The size of a message in bytes, whatever form it came in. */
export function messageBytes(data: unknown): number {
    if (typeof data === 'string') {
        return Buffer.byteLength(data);
    }
    if (Array.isArray(data)) {
        return data.reduce((sum, part) => sum + messageBytes(part), 0);
    }
    return data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data.byteLength : 0;
}

/** What an error is and where it arose. Never its message, which can quote what the connection sent. */
export function describeError(error: unknown): string {
    if (!(error instanceof Error)) {
        return typeof error;
    }
    const { code, kind } = error as NodeJS.ErrnoException & { kind?: unknown };
    // How a call of adb ended: `timeout`, `spawn`, `exit` or `unknown`.
    const adb = error.name === 'AdbExecError' ? String(kind) : undefined;
    const place = error.stack?.replace(error.message, () => '').match(/^\s+at .*$/m)?.[0];
    return [error.name, adb, code, place?.trim()].filter(Boolean).join(' ');
}

/**
 * Close the connection that sent a message the server cannot read or handle,
 * with one line in the log. For a multiplexed channel that is the connection
 * the channel belongs to.
 */
export function giveUpConnection(connection: WS | WebSocket | Multiplexer, error: unknown, bytes?: number): void {
    let socket = connection;
    while (socket instanceof Multiplexer) {
        socket = socket.ws;
    }
    if (givenUp.has(socket)) {
        return;
    }
    givenUp.add(socket);
    const what = bytes === undefined ? 'its data' : `a message of ${bytes} bytes`;
    log.warn(`closing a connection: ${what} could not be read or handled (${describeError(error)})`);
    try {
        socket.close(UNREADABLE_MESSAGE, 'unreadable message');
    } catch (closeError) {
        log.error(`closing it failed (${describeError(closeError)})`);
    }
}

/**
 * Close a connection that sends an unreadable message. `ws` calls every message
 * handler from this one event, and everything behind them runs within it (a
 * multiplexer's channels, however deep), so an error thrown by any of them
 * arrives here. A handler that rejects later is up to whoever calls it: see Mw.
 * Nothing but messages is covered.
 */
export function guardConnection(ws: WS): void {
    const emit = ws.emit;
    ws.emit = (event: string | symbol, ...args: unknown[]): boolean => {
        if (event !== 'message') {
            return Reflect.apply(emit, ws, [event, ...args]);
        }
        if (givenUp.has(ws)) {
            return false;
        }
        try {
            return Reflect.apply(emit, ws, [event, ...args]);
        } catch (error) {
            giveUpConnection(ws, error, messageBytes(args[0]));
            return true;
        }
    };
    // Bytes that are no WebSocket frame: `ws` closes the connection itself, and says so here.
    ws.on('error', (error) => giveUpConnection(ws, error));
}
