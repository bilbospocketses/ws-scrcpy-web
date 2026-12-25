import { EventEmitter } from 'node:events';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WS from 'ws';
import { waitFor } from '../../testSupport/waitFor';

/**
 * A connection that sends a message the server cannot read, or cannot handle,
 * is closed, and every other connection goes on. Real sockets, the real socket
 * server and the real multiplexer; stand-ins are what lies behind the handlers.
 */

const { log } = vi.hoisted(() => ({
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../Logger', () => ({ Logger: { for: () => log } }));
vi.mock('../Config', () => ({
    Config: { getInstance: () => ({ db: {}, adbPath: 'adb', dependenciesPath: '' }) },
}));
vi.mock('../auth/authState', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../auth/authState')>()),
    isAuthEnabled: () => false,
}));
vi.mock('../security/requestGate', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../security/requestGate')>()),
    evaluateWsConnection: () => ({ allowed: true }),
}));
vi.mock('../NodePtyResolver', () => ({ getNodePty: () => ({ available: false, reason: 'not here' }) }));
vi.mock('../goog-device/services/ControlCenter', () => {
    const center = {
        getId: () => 'id',
        getName: () => 'name',
        init: () => Promise.resolve(),
        getDevices: () => [],
        on() {},
        off() {},
        runCommand: () => Promise.reject(new Error('the device did not answer')),
    };
    return { ControlCenter: { getInstance: () => center, hasInstance: () => true } };
});

import { ACTION } from '../../common/Action';
import { ChannelCode } from '../../common/ChannelCode';
import { SHELL_FAILED } from '../../common/ShellCloseCode';
import { Message } from '../../packages/multiplexer/Message';
import { MessageType } from '../../packages/multiplexer/MessageType';
import { Multiplexer } from '../../packages/multiplexer/Multiplexer';
import { DeviceTracker } from '../goog-device/mw/DeviceTracker';
import { FileListing } from '../goog-device/mw/FileListing';
import { RemoteShell } from '../goog-device/mw/RemoteShell';
import { Mw, type RequestParameters } from '../mw/Mw';
import { ScanMw } from '../mw/ScanMw';
import { WebsocketMultiplexer } from '../mw/WebsocketMultiplexer';
import { guardConnection } from '../services/connectionGuard';
import { WebSocketServer } from '../services/WebSocketServer';

const CONTENT = 'words-that-stay-out-of-the-log';
const UNREADABLE = 4400;

/** Answers `echo`; throws for `throw`; rejects, a moment later, for anything else. */
class TestMw extends Mw {
    static override processChannel(ws: Multiplexer, code: string): Mw | undefined {
        return code === 'TEST' ? new TestMw(ws) : undefined;
    }
    static override processRequest(ws: WS, { action }: RequestParameters): Mw | undefined {
        return action === 'test' ? new TestMw(ws) : undefined;
    }
    constructor(ws: WS | Multiplexer) {
        super(ws);
    }
    protected onSocketMessage(event: WS.MessageEvent): void | Promise<void> {
        const text = event.data.toString();
        if (text.startsWith('echo')) this.ws.send(text);
        else if (text.startsWith('throw')) throw new Error(text);
        else return Promise.resolve().then(() => Promise.reject(new Error(text)));
    }
}

let server: http.Server;
let base: string;

beforeEach(async () => {
    for (const method of Object.values(log)) method.mockReset();
    const sockets = WebSocketServer.getInstance();
    sockets.registerMw(WebsocketMultiplexer);
    sockets.registerMw(TestMw);
    sockets.registerPathHandler('/ws-scan', (ws, userId) => ScanMw.attach(ws, userId));
    ScanMw.setScanner({ isScanning: () => false } as never);
    for (const mw of [TestMw, DeviceTracker, RemoteShell, FileListing]) WebsocketMultiplexer.registerMw(mw);
    server = http.createServer();
    sockets.attachToServer({ server, port: 0 });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
    const servers = WebSocketServer.getInstance().getServers();
    for (const wss of servers) {
        for (const client of wss.clients) client.terminate();
        wss.close();
    }
    servers.length = 0;
    server.close();
});

interface Client {
    ws: WS;
    /** The code the server closed it with. */
    closed: number | undefined;
    channel(code: string, data?: Uint8Array): Promise<Multiplexer>;
}

async function connect(path = `/?action=${ACTION.MULTIPLEX}`): Promise<Client> {
    const ws = new WS(base + path);
    let mux: Multiplexer | undefined;
    const client: Client = {
        ws,
        closed: undefined,
        async channel(code, data = new Uint8Array(0)) {
            mux ??= Multiplexer.wrap(ws as unknown as WebSocket);
            const channel = mux.createChannel(Buffer.concat([Buffer.from(code), data]));
            await waitFor(() => expect(channel.readyState).toBe(channel.OPEN));
            return channel;
        },
    };
    ws.on('close', (code) => {
        client.closed = code;
    });
    ws.on('error', () => {});
    await waitFor(() => expect(ws.readyState).toBe(ws.OPEN));
    return client;
}

/** A second connection, to see that it goes on working. */
async function neighbor(): Promise<() => Promise<void>> {
    const channel = await (await connect()).channel('TEST');
    let count = 0;
    let last = '';
    channel.addEventListener('message', ({ data }) => {
        last = data;
    });
    return async () => {
        const text = `echo ${++count}`;
        channel.send(text);
        await waitFor(() => expect(last).toBe(text), { interval: 1 });
    };
}

/** Lines about a connection that is closed, as text. */
function lines(): string[] {
    return [...log.warn.mock.calls, ...log.error.mock.calls].map((args) => args.map(String).join(' '));
}

/** The connection is closed and logged once, without its content, while a second one works before and after. */
async function expectClosed(bad: Client, act: () => void, bytes?: number): Promise<void> {
    const echo = await neighbor();
    await echo();
    act();
    // Many more turns than a close needs; the second connection is the clock.
    for (let turn = 0; turn < 200 && bad.closed === undefined; turn++) await echo();

    expect(bad.closed, 'the code it was closed with').toBeDefined();
    if (bytes !== undefined) {
        expect(bad.closed).toBe(UNREADABLE);
        expect(lines()).toEqual([expect.stringContaining(`${bytes} bytes`)]);
    } else {
        expect(lines()).toHaveLength(1);
    }
    expect(JSON.stringify(Object.values(log).map((method) => method.mock.calls))).not.toContain(CONTENT);
    await echo();
}

describe('a multiplexed connection is closed for', () => {
    it.each<[string, string | Uint8Array, number]>([
        ['a text frame', CONTENT, CONTENT.length],
        ['an empty frame', new Uint8Array(0), 0],
        ['1 byte', Uint8Array.of(4), 1],
        ['2 bytes', Uint8Array.of(4, 0), 2],
        ['3 bytes', Uint8Array.of(32, 0, 0), 3],
        ['4 bytes', Uint8Array.of(64, 0, 0, 0), 4],
        ['a message of an unknown type', Message.createBuffer(77 as MessageType, 1, Buffer.from(CONTENT)), 35],
    ])('%s', async (_name, frame, bytes) => {
        const bad = await connect();
        await expectClosed(bad, () => bad.ws.send(frame), bytes);
    });

    it('a close message with one byte', async () => {
        const bad = await connect();
        const { id } = await bad.channel('TEST');
        await expectClosed(
            bad,
            () => bad.ws.send(Message.createBuffer(MessageType.CloseChannel, id, Uint8Array.of(1))),
            6,
        );
    });

    it('a channel whose handler throws', async () => {
        const bad = await connect();
        const channel = await bad.channel('TEST');
        const text = `throw ${CONTENT}`;
        await expectClosed(bad, () => channel.send(text), text.length + 5);
    });

    it('a channel whose handler rejects', async () => {
        const bad = await connect();
        const channel = await bad.channel('TEST');
        await expectClosed(bad, () => channel.send(CONTENT), CONTENT.length);
    });

    it('a device list command that cannot be read', async () => {
        const bad = await connect();
        const channel = await bad.channel(ChannelCode.GTRC);
        await expectClosed(bad, () => channel.send(CONTENT), CONTENT.length + 5);
    });

    it.each([CONTENT, 'null'])('a shell that starts with %j', async (text) => {
        const bad = await connect();
        const channel = await bad.channel(ChannelCode.SHEL);
        // The first is thrown, with the 5 bytes of the message's head; the second is rejected.
        await expectClosed(bad, () => channel.send(text), text === 'null' ? 4 : text.length + 5);
    });

    it('a file request that is cut off, and an upload that cannot be read', async () => {
        const serial = Buffer.from('serial-1');
        const length = Buffer.alloc(4);
        length.writeInt32LE(serial.length);
        for (const upload of [false, true]) {
            for (const method of Object.values(log)) method.mockClear();
            const bad = await connect();
            const files = await bad.channel(ChannelCode.FSLS, Buffer.concat([length, serial]));
            log.info.mockClear();
            const request = files.createChannel(Buffer.from(upload ? 'SEND' : 'LIST'));
            await expectClosed(bad, () => {
                if (upload) request.send(Uint8Array.of(1, 2, 3));
            });
            expect(bad.closed).toBe(UNREADABLE);
        }
    });
});

describe('any other connection is closed for', () => {
    it.each(['throw', 'reject'])('a handler that ends in %s', async (how) => {
        const bad = await connect('/?action=test');
        const text = `${how} ${CONTENT}`;
        await expectClosed(bad, () => bad.ws.send(text), text.length);
    });

    it('a scan message without a type', async () => {
        const bad = await connect('/ws-scan');
        await expectClosed(bad, () => bad.ws.send('null'), 4);
    });

    it.each(['/?action=test', '/ws-scan', `/?action=${ACTION.MULTIPLEX}`])(
        'bytes that are no WebSocket frame, on %s',
        async (path) => {
            const bad = await connect(path);
            const socket = (bad.ws as unknown as { _socket: { write(data: Uint8Array): void } })._socket;
            await expectClosed(bad, () => socket.write(Uint8Array.of(0xf1, 0x80, 0, 0, 0, 0)));
        },
    );
});

describe('what stays as it was', () => {
    it('many unreadable messages cost one line', async () => {
        const bad = await connect();
        await expectClosed(
            bad,
            () => {
                for (let i = 0; i < 50; i++) bad.ws.send(CONTENT);
            },
            CONTENT.length,
        );
    });

    it('a readable message that only fails keeps the connection', async () => {
        const client = await connect();
        const shell = await client.channel(ChannelCode.SHEL);
        const devices = await client.channel(ChannelCode.GTRC);
        shell.send(JSON.stringify({ id: 1, type: 'shell', data: { type: 'start', udid: 'x' } }));
        devices.send(JSON.stringify({ id: 1, type: 'update_interfaces', data: { udid: 'x' } }));
        await waitFor(() => expect(lines()).toHaveLength(2));
        const echo = await neighbor();
        for (let turn = 0; turn < 20; turn++) await echo();

        expect(client.closed).toBeUndefined();
        expect(lines().join()).toContain('node-pty not available');
        expect(lines().join()).toMatch(/a command of \d+ bytes failed/);
    });

    it('a shell that cannot start ends alone, although a key is typed into it', async () => {
        const client = await connect();
        const other = await client.channel('TEST');
        const shell = await client.channel(ChannelCode.SHEL);
        const ends: Array<[number, string]> = [];
        shell.addEventListener('close', ({ code, reason }) => ends.push([code, reason]));
        shell.send(JSON.stringify({ id: 1, type: 'shell', data: { type: 'start', udid: CONTENT } }));
        // Typed before the window can know: the key is on its way already.
        shell.send('a');

        let answer = '';
        other.addEventListener('message', ({ data }) => {
            answer = data;
        });
        other.send('echo after');
        await waitFor(() => expect([answer, client.closed]).not.toEqual(['', undefined]));

        expect(client.closed).toBeUndefined();
        expect(answer).toBe('echo after');
        expect(ends).toEqual([[SHELL_FAILED, 'the shell cannot start: node-pty not available: not here']]);
        expect(lines()).toEqual([expect.stringContaining('node-pty not available: not here')]);
    });

    it('an error outside a message is not caught here', () => {
        const ws = new EventEmitter();
        guardConnection(ws as WS);
        ws.on('close', () => {
            throw new Error('elsewhere');
        });
        expect(() => ws.emit('close')).toThrow('elsewhere');
    });
});
