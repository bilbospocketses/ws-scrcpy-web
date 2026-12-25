import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';
import { ChannelId } from '../../common/ChannelId';

/**
 * Text to type arrives on its own channel of the stream's WebSocket, is typed
 * with adb's `input text` rather than through scrcpy, and is answered when the
 * device is through with it.
 */

type Child = EventEmitter & { command: string; killed: boolean };
const h = vi.hoisted(() => ({ children: [] as unknown[] }));

vi.mock('../AdbClient', () => {
    class AdbClient {
        shellSpawn(serial: string, command: string) {
            const child = Object.assign(new EventEmitter(), {
                command: `${serial}: ${command}`,
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                killed: false,
                kill() {
                    child.killed = true;
                    child.emit('close', null, 'SIGTERM');
                    return true;
                },
            });
            h.children.push(child);
            return child;
        }
        removeReverse = () => Promise.resolve();
        removeForward = () => Promise.resolve();
    }
    return { AdbClient };
});

vi.mock('../Config', () => ({
    Config: {
        getInstance: () => ({ adbPath: 'adb', dependenciesPath: '/deps' }),
    },
}));

vi.mock('../goog-device/services/ControlCenter', () => ({
    ControlCenter: { hasInstance: () => false },
}));

vi.mock('../scrcpyServerVersion', () => ({
    getInstalledScrcpyServerVersion: () => '5.0',
}));

const logged = vi.hoisted(() => [] as string[]);
vi.mock('../Logger', () => {
    const note = (...args: unknown[]) => logged.push(args.map(String).join(' '));
    const all = { info: note, warn: note, error: note, debug: note };
    return { Logger: { for: () => all } };
});

import { waitFor } from '../../testSupport/waitFor';
import { ScrcpyConnection } from '../ScrcpyConnection';

class FakeWs extends EventEmitter {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public bufferedAmount = 0;
    public close = vi.fn(() => {
        this.readyState = this.CLOSING;
    });
    public sent: Buffer[] = [];
    public send(data: Buffer): void {
        this.sent.push(data);
    }
    public terminate = vi.fn();
    addEventListener(type: string, listener: (...args: unknown[]) => void): void {
        this.on(type, listener);
    }
}

class FakeSocket extends EventEmitter {
    public destroyed = false;
    public written: Buffer[] = [];
    destroy(): void {
        this.destroyed = true;
    }
    write(data: Buffer): boolean {
        this.written.push(data);
        return true;
    }
}

let ws: FakeWs;
let control: FakeSocket;
let connection: ScrcpyConnection;
const children = () => h.children as Child[];

function open(query = ''): void {
    connection = ScrcpyConnection.processRequest(ws as never, {
        action: ACTION.STREAM_SCRCPY,
        url: new URL(`http://localhost/?action=stream&udid=device-1${query}`),
        request: {} as never,
    })!;
    (connection as unknown as { controlSocket: FakeSocket }).controlSocket = control;
}

function request(body: unknown): void {
    const payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    ws.emit('message', {
        data: Buffer.concat([Buffer.from([ChannelId.TEXT]), payload]),
    });
}

const answers = () =>
    ws.sent.filter((data) => data[0] === ChannelId.TEXT).map((data) => JSON.parse(data.subarray(1).toString()));

beforeEach(() => {
    h.children.length = 0;
    logged.length = 0;
    ws = new FakeWs();
    control = new FakeSocket();
    // The real start() runs adb; these tests are about the running session.
    vi.spyOn(ScrcpyConnection.prototype as unknown as { start(): Promise<void> }, 'start').mockReturnValue(
        new Promise<void>(() => {}),
    );
});

afterEach(() => {
    connection.release();
    vi.restoreAllMocks();
});

describe('ScrcpyConnection — text to type', () => {
    it('is typed on this device, answered when it is through, and never given to scrcpy', async () => {
        open();
        request({ id: 5, text: 'hé' });
        await waitFor(() => expect(children()).toHaveLength(1));
        expect(children()[0]!.command).toBe(`device-1: input text 'h\u0301e'`);
        expect(answers()).toEqual([]);

        children()[0]!.emit('close', 0, null);

        await waitFor(() => expect(answers()).toHaveLength(1));
        expect(answers()).toEqual([{ id: 5, elapsedMs: expect.any(Number) }]);
        expect(control.written, 'nothing there, so no clipboard message either').toEqual([]);
    });

    it('goes to the display the stream shows', async () => {
        open('&displayId=3');
        request({ id: 1, text: 'x' });
        await waitFor(() => expect(children()).toHaveLength(1));
        expect(children()[0]!.command).toBe(`device-1: input -d 3 text 'x'`);
    });

    it('goes round the `input` script when the device runs Android 5', async () => {
        const steps = ScrcpyConnection.prototype as unknown as {
            start(): Promise<void>;
            getSdkInt(): Promise<number>;
            listAudioEncoders(): Promise<string[]>;
        };
        vi.mocked(steps.start).mockRestore();
        vi.spyOn(steps, 'getSdkInt').mockResolvedValue(22);
        vi.spyOn(steps, 'listAudioEncoders').mockResolvedValue([]);
        open();
        // It gets no further than that here: there is no device to push scrcpy-server to.
        await waitFor(() => expect(logged.join('\n')).toContain('sdk=22'));
        request({ id: 1, text: 'x' });
        await waitFor(() => expect(children()).toHaveLength(1));
        expect(children()[0]!.command).toMatch(/^device-1: CLASSPATH=\S+ app_process .* text 'x'$/);
    });

    it('is answered with the reason when the device refuses it, and is not in the log', async () => {
        open();
        request({ id: 2, text: 'my password' });
        await waitFor(() => expect(children()).toHaveLength(1));
        children()[0]!.emit('close', 1, null);
        await waitFor(() => expect(answers()).toHaveLength(1));
        expect(answers()).toEqual([{ id: 2, error: expect.stringContaining('the device did not take it') }]);
        expect(logged.join('\n')).toContain('device-1');
        expect(logged.join('\n')).not.toContain('my password');
    });

    it('is refused while the device takes no input', async () => {
        open();
        control.destroy();
        request({ id: 3, text: 'x' });
        await waitFor(() => expect(answers()).toEqual([{ id: 3, error: 'not connected' }]));
        expect(children()).toHaveLength(0);
    });

    it.each(['no json', '7', 'null', '{"text":"x"}'])('ignores a message without an id: %s', async (body) => {
        open();
        expect(() => request(body)).not.toThrow();
        request({ id: 4, text: 'x' });
        await waitFor(() => expect(children()).toHaveLength(1));
        expect(answers()).toEqual([]);
    });

    it('ends with the session', async () => {
        open();
        request({ id: 1, text: 'one' });
        request({ id: 2, text: 'two' });
        await waitFor(() => expect(children()).toHaveLength(1));
        connection.release();
        expect(children()[0]!.killed).toBe(true);
        await new Promise((resolve) => setImmediate(resolve));
        expect(children()).toHaveLength(1);
    });
});
