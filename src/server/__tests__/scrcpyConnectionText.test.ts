import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';
import { ChannelId } from '../../common/ChannelId';

/**
 * Text to type arrives on its own channel of the stream's WebSocket, is typed
 * with adb's `input text` rather than through scrcpy, and is answered when the
 * device is through with it.
 */

type Child = EventEmitter & { command: string; script?: string; killed: boolean; stderr: EventEmitter };
const h = vi.hoisted(() => ({ children: [] as unknown[], typesLongText: true }));

vi.mock('../AdbClient', () => {
    class AdbClient {
        shellSpawn(serial: string, command: string, stdin?: string) {
            const child = Object.assign(new EventEmitter(), {
                command: `${serial}: ${command}`,
                stdin:
                    stdin === 'pipe'
                        ? Object.assign(new EventEmitter(), {
                              end(data: string) {
                                  Object.assign(child, { script: data });
                              },
                          })
                        : null,
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                killed: false,
                kill() {
                    child.killed = true;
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

// The switch in both positions, whichever one the source has.
vi.mock('../goog-device/DeviceTyper', async (importOriginal) => {
    const original = await importOriginal<typeof import('../goog-device/DeviceTyper')>();
    return Object.defineProperty({ ...original }, 'TYPES_LONG_TEXT', { get: () => h.typesLongText });
});

vi.mock('../Config', () => ({
    Config: {
        getInstance: () => ({ adbPath: 'adb', dependenciesPath: '/deps' }),
    },
}));

vi.mock('../goog-device/services/ControlCenter', () => ({
    ControlCenter: { hasInstance: () => false },
}));

vi.mock('../ensureScrcpyServerPushed', () => ({ ensureScrcpyServerPushed: () => Promise.resolve() }));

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
/** Another one for each test: a piece that was cut off holds its device for ten seconds. */
let device = '';
let devices = 0;
const children = () => h.children as Child[];

function open(query = '', sdkInt = 33): void {
    connection = ScrcpyConnection.processRequest(ws as never, {
        action: ACTION.STREAM_SCRCPY,
        url: new URL(`http://localhost/?action=stream&udid=${device}${query}`),
        request: {} as never,
    })!;
    Object.assign(connection, { controlSocket: control, sdkInt });
}

const script = (command: string) => `{ ${command}\n} </dev/null\n`;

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
    h.typesLongText = true;
    logged.length = 0;
    device = `device-${++devices}`;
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
        expect(children()[0]!.command, 'fixed words only').toBe(`${device}: exec sh`);
        expect(children()[0]!.script).toBe(script(`input text 'h\u0301e'`));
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
        expect(children()[0]!.script).toBe(script(`input -d 3 text 'x'`));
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
        open('', 0);
        // It gets no further than that here: there is no device to push scrcpy-server to.
        await waitFor(() => expect(logged.join('\n')).toContain('sdk=22'));
        request({ id: 1, text: 'x' });
        await waitFor(() => expect(children()).toHaveLength(1));
        expect(children()[0]!.command).toMatch(/^device-\d+: CLASSPATH=\S+ app_process .* text 'x'$/);
    });

    it('is answered with the reason when the device refuses it, and is not in the log', async () => {
        open();
        request({ id: 2, text: 'my password' });
        await waitFor(() => expect(children()).toHaveLength(1));
        children()[0]!.stderr.emit('data', Buffer.from("sh: syntax error near 'my password'"));
        children()[0]!.emit('close', 1, null);
        await waitFor(() => expect(answers()).toHaveLength(1));
        expect(answers()).toEqual([{ id: 2, error: 'the device did not take it (exit code 1)' }]);
        expect(logged.join('\n')).toContain(device);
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

    it('ends on a cancel, although the child never does', async () => {
        open();
        request({ id: 1, text: 'one' });
        await waitFor(() => expect(children()).toHaveLength(1));
        request({ cancel: true });
        expect(children()[0]!.killed).toBe(true);
        await waitFor(() => expect(answers()).toEqual([{ id: 1, error: 'stopped' }]));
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
        expect(answers()).toEqual([]);
    });

    describe('and what goes to scrcpy meanwhile', () => {
        const SHORT = Buffer.from([1, 0, 0, 0, 1, 0x78]);
        const TOUCH = Buffer.from([2, 9]);
        const ENTER = Buffer.from([0, 66]);
        const send = (payload: Buffer) =>
            ws.emit('message', { data: Buffer.concat([Buffer.from([ChannelId.CONTROL]), payload]) });

        it.each(['while a piece is being typed', 'after a stop'])('is never held up: %s', async (when) => {
            open();
            request({ id: 1, text: 'one' });
            await waitFor(() => expect(children()).toHaveLength(1));
            if (when === 'after a stop') request({ cancel: true });
            for (const message of [SHORT, TOUCH, ENTER, SHORT, TOUCH]) {
                send(message);
                expect(control.written.at(-1), 'in the same turn').toEqual(message);
            }
            expect(control.written).toEqual([SHORT, TOUCH, ENTER, SHORT, TOUCH]);
        });
    });

    describe('and the question whether the device is busy', () => {
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        });
        afterEach(() => {
            vi.useRealTimers();
        });
        let lastId = 100;
        const isBusy = () => {
            const id = ++lastId;
            request({ id, isBusy: true });
            // At once: nothing waits for a device here.
            expect(answers().at(-1)).toEqual({ id, busy: expect.any(Boolean) });
            return answers().at(-1).busy;
        };

        it('is yes while a piece is being typed, and no a moment after it has ended', () => {
            open();
            expect(isBusy()).toBe(false);
            request({ id: 1, text: 'one' });
            expect(isBusy()).toBe(true);
            children()[0]!.emit('close', 0, null);
            expect(isBusy()).toBe(false);
            expect(children(), 'asking types nothing').toHaveLength(1);
            expect(control.written).toEqual([]);
        });

        it('is yes after a stop, until ten seconds after that piece began', async () => {
            open();
            request({ id: 1, text: 'one' });
            await vi.advanceTimersByTimeAsync(3000);
            request({ cancel: true });
            children()[0]!.emit('close', null, 'SIGKILL');
            expect(isBusy()).toBe(true);
            await vi.advanceTimersByTimeAsync(6999);
            expect(isBusy()).toBe(true);
            await vi.advanceTimersByTimeAsync(1);
            expect(isBusy()).toBe(false);
        });

        it("is yes for another viewer's piece too", () => {
            open();
            const mine = connection;
            open();
            request({ id: 1, text: 'one' });
            expect(answers()).toEqual([]);
            expect(isBusy()).toBe(true);
            mine.release();
        });

        it.each(['without the Android version', 'with long texts switched off'])('is answered %s too', (how) => {
            open();
            request({ id: 1, text: 'one' });
            const typing = connection;
            if (how === 'with long texts switched off') h.typesLongText = false;
            open('', how === 'without the Android version' ? 0 : 33);
            expect(isBusy()).toBe(true);
            typing.release();
        });

        it('is no when the device is not reached, so that the text meets the real reason', () => {
            open();
            control.destroy();
            expect(isBusy()).toBe(false);
        });
    });
});

describe('ScrcpyConnection — whether it types long texts', () => {
    const steps = ScrcpyConnection.prototype as unknown as Record<string, () => unknown>;

    /** What the browser is told in the opening metadata, by a start on a device of this version. */
    async function metadata(sdkInt: number): Promise<Record<string, unknown>> {
        vi.mocked(steps['start']!).mockRestore();
        vi.spyOn(steps, 'getSdkInt').mockResolvedValue(sdkInt);
        vi.spyOn(steps, 'listAudioEncoders').mockResolvedValue([]);
        const sockets = () => Promise.resolve([new FakeSocket(), new FakeSocket(), control]);
        vi.spyOn(steps, 'startWithReverseTunnel').mockImplementation(sockets);
        vi.spyOn(steps, 'startWithForwardTunnel').mockImplementation(sockets);
        vi.spyOn(steps, 'parseMetadata').mockResolvedValue({ deviceName: 'phone', videoCodec: 'h264' });
        vi.spyOn(steps, 'startForwarding').mockReturnValue(undefined);
        open();
        const sent = () => ws.sent.find((data) => data[0] === ChannelId.METADATA);
        await waitFor(() => expect(sent()).toBeDefined());
        return JSON.parse(sent()!.subarray(1).toString());
    }

    it.each([
        ['yes, on Android 13', 33, true],
        ['yes, on Android 5', 21, true],
        ['no, when the version is not known', 0, false],
        ['no, with long texts switched off', 33, false],
    ])('%s', async (name, sdkInt, typesLongText) => {
        h.typesLongText = !name.includes('switched off');
        expect(await metadata(sdkInt)).toEqual({ deviceName: 'phone', videoCodec: 'h264', typesLongText });
    });

    it('takes none either when they are switched off, whatever a page asks for', async () => {
        h.typesLongText = false;
        open();
        request({ id: 1, text: 'one' });
        await waitFor(() => expect(answers()).toEqual([{ id: 1, error: 'long texts are switched off' }]));
        expect(children()).toHaveLength(0);
    });
});
