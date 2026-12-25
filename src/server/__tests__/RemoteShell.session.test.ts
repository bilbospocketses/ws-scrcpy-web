import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type WS from 'ws';
import { waitFor } from '../../testSupport/waitFor';

/**
 * A whole shell session as the browser drives it: two real multiplexers joined
 * by a socket pair, with RemoteShell on the server's end of the channel. Only
 * the pseudo-terminal (it would run adb), the config and the log are stand-ins.
 * Each group runs for the platforms it names, whatever machine runs the test.
 */

const { logWarn, logError, pty, host } = vi.hoisted(() => ({
    logWarn: vi.fn(),
    logError: vi.fn(),
    pty: { spawn: vi.fn() },
    host: { platform: 'linux' as NodeJS.Platform },
}));

vi.mock('os', async (importOriginal) => ({
    ...(await importOriginal<typeof import('os')>()),
    platform: () => host.platform,
}));

vi.mock('../Logger', () => {
    const log = { info() {}, warn: logWarn, error: logError, debug() {} };
    return { Logger: { for: () => log } };
});
vi.mock('../Config', () => ({ Config: { getInstance: () => ({ adbPath: 'adb' }) } }));
vi.mock('../NodePtyResolver', () => ({ getNodePty: () => ({ available: true, pty }) }));

import { ACTION } from '../../common/Action';
import { ChannelCode } from '../../common/ChannelCode';
import { SHELL_FAILED } from '../../common/ShellCloseCode';
import { Multiplexer } from '../../packages/multiplexer/Multiplexer';
import type { AdbDaemonManager as AdbDaemonManagerClass } from '../AdbDaemonManager';
import type { RemoteShell as RemoteShellClass } from '../goog-device/mw/RemoteShell';

const PLATFORMS = ['linux', 'win32'] as const;

/** One end of an in-memory socket; what it sends arrives at its peer at once. */
class SocketEnd extends EventTarget {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public binaryType = 'arraybuffer';
    public peer?: SocketEnd;

    send(data: Uint8Array): void {
        this.peer?.dispatchEvent(new MessageEvent('message', { data: data.slice().buffer }));
    }

    close(): void {
        this.drop();
        this.peer?.drop();
    }

    drop(): void {
        this.readyState = this.CLOSED;
        this.dispatchEvent(new CloseEvent('close', { code: 1006 }));
    }
}

/** What the console itself wrote for a child that prints nothing: measured on Windows 11 build 26300. */
const CONSOLE_FIRST_BYTES = '\x1b[?9001h\x1b[?1004h';

/** Something the user typed: it is in no log line. */
const TYPED = 'typed-by-the-user';

/**
 * node-pty 1.1.0's terminal. On Windows, until the first output has been handed
 * to every data listener, a write, a resize or a kill is queued, and it then
 * runs inside the socket's own data event, where nothing of ours can catch what
 * it throws; elsewhere each runs at once. The input is a real stream, as on
 * Windows, where the data goes to net.Socket.write as it came: that takes a
 * string or a view, and throws for a bare ArrayBuffer. And on Windows the console
 * writes CONSOLE_FIRST_BYTES soon after the spawn, so the queue does run. Output
 * is a string on Windows, where node-pty decodes it itself, and a Buffer elsewhere.
 */
class FakePty {
    public readonly pid = 4711;
    /** Windows: how often a kill closed the console, and stopped the output worker. */
    public consoleCloses = 0;
    public workerDisposals = 0;
    public readonly kill = vi.fn((): void => {
        this.whenReady(() => {
            if (!this.windows) return;
            // The native side forgets the console when its process exits, so a
            // later kill finds none to close. Only the worker is left to stop.
            if (!this.exited) this.consoleCloses++;
            if (this.workerDisposals === 0) this.workerDisposals++;
        });
    });
    private readonly windows = host.platform === 'win32';
    private exited = false;
    public readonly write = vi.fn((data: string | Buffer): void => {
        this.whenReady(() => this.input.write(data));
    });
    private readonly inputChunks: Buffer[] = [];
    private readonly input = new Writable({
        write: (chunk: Buffer, _encoding, done) => {
            this.inputChunks.push(chunk);
            done();
        },
    });
    /** Where output comes from. The terminal's own `on` is this one's. */
    private readonly outSocket = new EventEmitter();
    /** Windows: the thread that reads the console's output. */
    private readonly worker = new EventEmitter();
    /**
     * Not in node-pty's API: on Windows its terminal keeps the input socket and the worker here, and the exit
     * code from the moment the process has ended, which is a second or more before its exit event.
     */
    public _agent: unknown = this.windows
        ? { inSocket: this.input, exitCode: undefined, _conoutSocketWorker: { _worker: this.worker } }
        : undefined;
    private connected = false;
    /** Reached only by a resize that node-pty really carries out. */
    public readonly resized = vi.fn();
    private readonly dataListeners: Array<(data: string | Buffer) => void> = [];
    private readonly exitListeners: Array<(event: { exitCode: number }) => void> = [];
    private deferred: Array<() => void> = [];
    private ready = !this.windows;
    /** Windows: settles once the console's own bytes are out; rejects with what a listener or a queued call threw. */
    public readonly consoleReady = new Promise<void>((resolve, reject) => {
        setImmediate(() => {
            try {
                this.consoleWritesFirst();
                resolve();
            } catch (error) {
                reject(error);
            }
        });
    });

    constructor() {
        if (!this.windows) this.connectOutput();
    }

    /** Only from here on does node-pty listen for errors itself. It rethrows what it does not know, unless it is not alone. */
    private connectOutput(): void {
        if (this.connected) return;
        this.connected = true;
        this.outSocket.on('error', (error: NodeJS.ErrnoException) => {
            if (error.code === 'EIO' || (error.code === 'EAGAIN' && !this.windows)) return;
            if (this.outSocket.listenerCount('error') < 2) throw error;
        });
        this.outSocket.emit('connect');
    }

    on(name: string, listener: (error: Error) => void): void {
        this.outSocket.on(name, listener);
    }

    private consoleWritesFirst(): void {
        if (!this.ready) this.output(CONSOLE_FIRST_BYTES);
    }

    onData(listener: (data: string | Buffer) => void): { dispose(): void } {
        this.dataListeners.push(listener);
        return { dispose() {} };
    }

    onExit(listener: (event: { exitCode: number }) => void): { dispose(): void } {
        this.exitListeners.push(listener);
        return { dispose() {} };
    }

    resize(cols: number, rows: number): void {
        this.whenReady(() => this.resized(cols, rows));
    }

    /** The input socket reports a failed write. With no listener on it this throws, as an uncaught exception would. */
    failInput(code: string): void {
        this.input.emit('error', Object.assign(new Error(`write ${code}: ${TYPED}`), { code }));
    }

    /** The same for the output, and for the worker. */
    failOutput(code: string): void {
        this.outSocket.emit('error', Object.assign(new Error(`read ${code}: ${TYPED}`), { code }));
    }

    failWorker(code: string): void {
        this.worker.emit('error', Object.assign(new Error(`read ${code}: ${TYPED}`), { code }));
    }

    /** The process has ended; its exit event comes later. */
    processEnds(exitCode: number): void {
        Object.assign(this._agent as object, { exitCode });
    }

    /** All the bytes the process has been given so far. */
    typed(): Buffer {
        return Buffer.concat(this.inputChunks);
    }

    private whenReady(run: () => void): void {
        if (this.ready) {
            run();
        } else {
            this.deferred.push(run);
        }
    }

    output(text: string | Buffer): void {
        this.connectOutput();
        const data = typeof text === 'string' && !this.windows ? Buffer.from(text) : text;
        for (const listener of [...this.dataListeners]) listener(data);
        this.ready = true;
        const deferred = this.deferred;
        this.deferred = [];
        for (const run of deferred) run();
    }

    exit(exitCode: number): void {
        this.consoleWritesFirst();
        this.exited = true;
        for (const listener of [...this.exitListeners]) listener({ exitCode });
    }
}

const EXITED = 'Cannot resize a pty that has already exited';

/** RemoteShell as it loads on each platform: it reads the platform once. */
const loaded = new Map<string, typeof RemoteShellClass>();
let RemoteShell: typeof RemoteShellClass;
/** The stop of adb that each of them knows: one copy per load, as of RemoteShell. */
const managers = new Map<string, typeof AdbDaemonManagerClass>();

let terminals: FakePty[];
let browserSocket: SocketEnd;
let channel: Multiplexer;
/** Called with the code each time the browser's end of the channel closes. */
const closed = vi.fn<(code: number) => void>();
/** Everything the browser has been sent to show. */
let received = '';

beforeAll(async () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
        host.platform = platform;
        vi.resetModules();
        loaded.set(platform, (await import('../goog-device/mw/RemoteShell')).RemoteShell);
        managers.set(platform, (await import('../AdbDaemonManager')).AdbDaemonManager);
    }
});

async function connect(platform: NodeJS.Platform): Promise<void> {
    host.platform = platform;
    RemoteShell = loaded.get(platform)!;
    terminals = [];
    pty.spawn.mockReset().mockImplementation(() => {
        const terminal = new FakePty();
        terminals.push(terminal);
        return terminal;
    });
    logWarn.mockReset();
    logError.mockReset();

    browserSocket = new SocketEnd();
    const serverSocket = new SocketEnd();
    browserSocket.peer = serverSocket;
    serverSocket.peer = browserSocket;
    Multiplexer.wrap(serverSocket as unknown as WebSocket).on('channel', ({ channel: serverChannel }) => {
        RemoteShell.processChannel(serverChannel, ChannelCode.SHEL);
    });
    channel = Multiplexer.wrap(browserSocket as unknown as WebSocket).createChannel(
        new TextEncoder().encode(ChannelCode.SHEL),
    );
    closed.mockReset();
    channel.addEventListener('close', (event) => closed(event.code));
    received = '';
    channel.addEventListener('message', ({ data }) => {
        received += typeof data === 'string' ? data : Buffer.from(data).toString();
    });
    await waitFor(() => expect(channel.readyState).toBe(channel.OPEN));
}

afterEach(() => {
    if (browserSocket.readyState !== browserSocket.CLOSED) browserSocket.close();
});

/** What ShellModal sends for each control message. */
function control(type: string, fields: Record<string, unknown> = {}): string {
    return JSON.stringify({ id: 1, type: 'shell', data: { type, udid: 'serial-1', ...fields } });
}

function start(fields: Record<string, unknown> = { rows: 30, cols: 100 }): FakePty {
    channel.send(control('start', fields));
    expect(terminals).toHaveLength(1);
    return terminals[0]!;
}

/** The first output of a session: the console's own on Windows, the device's prompt elsewhere. */
async function firstOutput(terminal: FakePty): Promise<void> {
    if (host.platform === 'win32') {
        await terminal.consoleReady;
    } else {
        terminal.output('$ ');
    }
    await flushMicrotasks();
}

/** The device prints its prompt: from here on the shell takes input. */
async function prompt(terminal: FakePty): Promise<void> {
    await terminal.consoleReady;
    terminal.output('$ ');
    await flushMicrotasks();
}

/** A started session whose device has printed its prompt. */
async function startWithPrompt(): Promise<FakePty> {
    const terminal = start();
    await prompt(terminal);
    return terminal;
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe.each(PLATFORMS)('RemoteShell ends its terminal exactly once on %s', (platform) => {
    beforeEach(() => connect(platform));

    it('on stop, whose release closes the channel and so releases again', async () => {
        const terminal = await startWithPrompt();

        channel.send(control('stop'));

        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(terminal.write).not.toHaveBeenCalled();
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('on stop, then the channel close the browser sends right after it, then the process exit', async () => {
        const terminal = await startWithPrompt();

        channel.send(control('stop'));
        channel.close();
        terminal.exit(1);
        browserSocket.close();

        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it('on a closed channel, then the process exit', async () => {
        const terminal = await startWithPrompt();

        channel.close();
        terminal.exit(1);

        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it('on a lost connection', async () => {
        const terminal = await startWithPrompt();

        browserSocket.close();
        terminal.exit(1);

        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it('and still closes the channel when the kill throws', async () => {
        const terminal = await startWithPrompt();
        terminal.kill.mockImplementation(() => {
            throw new Error('kill failed');
        });

        channel.send(control('stop'));

        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(closed).toHaveBeenCalledTimes(1);
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('kill failed'));
    });

    it('when adb is stopped, and the exit and the release follow', async () => {
        const terminal = await startWithPrompt();
        const adb = managers.get(platform)!;
        const allowAdb = adb.keepStopped();

        await adb.stopServer(() => Promise.resolve());
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        terminal.exit(1);
        channel.close();
        allowAdb();

        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it('when adb is stopped at the moment it learns of the terminal', async () => {
        const adb = managers.get(platform)!;
        const track = adb.track.bind(adb);
        const known = vi.spyOn(adb, 'track').mockImplementation((client, ended) => {
            track(client, ended);
            client.kill();
        });
        const terminal = start();
        known.mockRestore();
        await terminal.consoleReady;
        expect(terminal.kill).toHaveBeenCalledTimes(1);

        terminal.exit(1);
        channel.close();
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });
});

// The exit comes first here. On Windows one kill() has to follow it, or node-pty
// never stops the worker thread that reads the console's output. Elsewhere none
// may: kill() would only signal a pid that can belong to another process by then.
it.each([
    ['linux', 0],
    ['win32', 1],
] as const)(
    'RemoteShell on %s kills a terminal that has exited %i times, whatever comes after',
    async (platform, kills) => {
        await connect(platform);
        const terminal = await startWithPrompt();
        const adb = managers.get(platform)!;

        terminal.exit(0);
        expect(terminal.kill).toHaveBeenCalledTimes(kills);
        channel.close();
        const allowAdb = adb.keepStopped();
        await adb.stopServer(() => Promise.resolve());
        allowAdb();

        expect(terminal.kill).toHaveBeenCalledTimes(kills);
    },
);

describe('RemoteShell on win32 has node-pty stop its output worker', () => {
    beforeEach(() => connect('win32'));

    it('once, when the exit closes the channel at once', async () => {
        const terminal = await startWithPrompt();
        // The prompt has gone out, so nothing holds the close back.
        await waitFor(() => expect(received).toContain('$ '));

        terminal.exit(0);

        expect(closed).toHaveBeenCalledWith(1000);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(terminal).toMatchObject({ workerDisposals: 1, consoleCloses: 0 });
    });

    it('once, when the exit waits for the last output to be sent', async () => {
        const terminal = await startWithPrompt();
        terminal.output('bye');

        terminal.exit(3);

        await waitFor(() => expect(closed).toHaveBeenCalledWith(4500));
        expect(received).toBe(`${CONSOLE_FIRST_BYTES}$ bye`);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(terminal).toMatchObject({ workerDisposals: 1, consoleCloses: 0 });
    });

    it('once, when a stop arrives between the exit and the close', async () => {
        const terminal = await startWithPrompt();
        terminal.output('bye');

        terminal.exit(0);
        channel.send(control('stop'));

        expect(closed).toHaveBeenCalledTimes(1);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(terminal).toMatchObject({ workerDisposals: 1, consoleCloses: 0 });
    });

    it('once, and close its console once, on stop, the channel close and then the exit', async () => {
        const terminal = await startWithPrompt();

        channel.send(control('stop'));
        channel.close();
        terminal.exit(1);

        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(terminal).toMatchObject({ workerDisposals: 1, consoleCloses: 1 });
    });

    it('and close its console with its first bytes, when a silent shell is stopped at once', async () => {
        const terminal = start();

        channel.send(control('stop'));
        channel.close();
        expect(terminal, 'node-pty holds the kill').toMatchObject({ workerDisposals: 0, consoleCloses: 0 });
        await terminal.consoleReady;

        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(terminal).toMatchObject({ workerDisposals: 1, consoleCloses: 1 });
    });

    it('once, when the process exits without printing anything', async () => {
        const terminal = start();
        await terminal.consoleReady;

        terminal.exit(1);

        await waitFor(() => expect(closed).toHaveBeenCalledWith(4500));
        expect(received).toBe(CONSOLE_FIRST_BYTES);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(terminal).toMatchObject({ workerDisposals: 1, consoleCloses: 0 });
    });

    it('and still closes the channel when that kill throws', async () => {
        const terminal = await startWithPrompt();
        await waitFor(() => expect(received).toContain('$ '));
        terminal.kill.mockImplementation(() => {
            throw new Error('kill failed');
        });

        terminal.exit(0);

        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(closed).toHaveBeenCalledWith(1000);
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('kill failed'));
    });
});

describe.each(['linux', 'darwin'] as const)(
    'RemoteShell on %s never kills a terminal whose process has exited',
    (platform) => {
        beforeEach(() => connect(platform));

        it('when the exit closes the channel at once', async () => {
            const terminal = start();

            terminal.exit(0);

            expect(closed).toHaveBeenCalledWith(1000);
            expect(terminal.kill).not.toHaveBeenCalled();
        });

        it('when the exit waits for the last output to be sent', async () => {
            const terminal = start();
            terminal.output('bye');

            terminal.exit(3);

            await waitFor(() => expect(closed).toHaveBeenCalledWith(4500));
            expect(terminal.kill).not.toHaveBeenCalled();
        });

        it('when a stop arrives between the exit and the close', async () => {
            const terminal = start();
            terminal.output('bye');

            terminal.exit(0);
            channel.send(control('stop'));

            expect(closed).toHaveBeenCalledTimes(1);
            expect(terminal.kill).not.toHaveBeenCalled();
        });
    },
);

describe.each(PLATFORMS)('RemoteShell holds what is typed before the device answers on %s', (platform) => {
    const HOLD_MS = 5_000;
    const HOLD_BYTES = 64 * 1024;

    beforeEach(async () => {
        await connect(platform);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    /** Output goes to the browser 5 ms after it came; then only the hold can have a timer left. */
    function flushOutput(): void {
        vi.advanceTimersByTime(5);
    }

    /** The smallest pieces output can come in: bytes, or characters on Windows, where node-pty decodes it. */
    function pieces(text: string): Array<string | Buffer> {
        return platform === 'win32' ? [...text] : [...Buffer.from(text)].map((byte) => Buffer.from([byte]));
    }

    it('and types it once, in order, at the first text', async () => {
        const terminal = start();
        channel.send('ec');
        channel.send(new TextEncoder().encode('ho '));
        channel.send('early');
        await terminal.consoleReady;
        expect(terminal.write).not.toHaveBeenCalled();

        await prompt(terminal);
        flushOutput();
        expect(vi.getTimerCount(), 'the timer of the hold').toBe(0);
        channel.send('\r');
        vi.advanceTimersByTime(HOLD_MS);

        expect(terminal.typed().toString()).toBe('echo early\r');
    });

    it('and starts typing once, however much text comes at the same moment', async () => {
        const terminal = start();
        await terminal.consoleReady;
        terminal.output('\x1b[m');
        await flushMicrotasks();
        const microtasks = vi.spyOn(globalThis, 'queueMicrotask');

        terminal.output('generic');
        terminal.output(':/ $ ');

        expect(microtasks).toHaveBeenCalledTimes(1);
        microtasks.mockRestore();
    });

    it('and passes on nothing for an empty frame, held or not', async () => {
        const terminal = start();
        channel.send('');
        channel.send(new Uint8Array(0));
        channel.send('a');
        await prompt(terminal);
        channel.send('');

        expect(terminal.write.mock.calls).toEqual([['a']]);
    });

    it.each(['\x1b[?1;2c', '\x1b[?62;4;9;22c', '\x1b[?6c'])(
        'but writes %j, the answer of the terminal itself, at once',
        async (answer) => {
            const terminal = start();
            channel.send('ec');
            channel.send(answer);
            channel.send('ho');

            expect(terminal.write.mock.calls).toEqual([[answer]]);
            await prompt(terminal);
            expect(terminal.write.mock.calls).toEqual([[answer], ['ec'], ['ho']]);
        },
    );

    it.each<[string, () => string | Uint8Array]>([
        ['in a longer paste', () => 'x\x1b[?1;2c'],
        ['followed by a key', () => '\x1b[?1;2c\r'],
        ['followed by a line feed', () => '\x1b[?1;2c\n'],
        ['twice in one frame', () => '\x1b[?1;2c\x1b[?1;2c'],
        ['as a binary frame', () => new TextEncoder().encode('\x1b[?1;2c')],
        ['without its digits', () => '\x1b[?c'],
    ])('also when the bytes of that answer come %s', async (_name, frame) => {
        const terminal = start();
        const input = frame();
        channel.send(input);
        await terminal.consoleReady;
        expect(terminal.write).not.toHaveBeenCalled();

        await prompt(terminal);
        expect(terminal.typed()).toEqual(Buffer.from(input as Uint8Array));
    });

    it('through output that is only escape sequences, even cut in two', async () => {
        const terminal = start();
        channel.send('ls\r');
        await terminal.consoleReady;

        // What the Windows console printed for a child that prints nothing, window title included.
        for (const output of [
            '\x1b[?25l\x1b[?9001l\x1b[?1004l\x1b[2J\x1b[m\x1b[H\x1b]0;C:\\adb\\adb.exe\x07\x1b[?25h',
            '\x1b',
            '[?90',
            '01h\r\n',
            '\x1b]0;adb',
            '.exe\x1b\\\x1b(B ',
        ]) {
            terminal.output(output);
            await flushMicrotasks();
            expect(terminal.write, JSON.stringify(output)).not.toHaveBeenCalled();
        }

        terminal.output('\x1b[1mgeneric:/ $ ');
        await flushMicrotasks();
        expect(terminal.typed().toString()).toBe('ls\r');
    });

    it.each<[string, string]>([
        ['a DCS string', '\x1bP1$r0 q\x1b\\'],
        ['an APC string', '\x1b_Gi=1;note\x1b\\'],
        ['a PM string', '\x1b^note\x1b\\'],
        ['an SOS string', '\x1bXnote\x1b\\'],
        ['C1 codes', '\u0080\u0085\u0099'],
        ['an 8-bit color', '\u009b31m'],
        ['an 8-bit window title', '\u009d0;adb\u009c'],
        ['8-bit DCS, SOS, PM and APC strings', '\u0090q\u009c\u0098s\u009c\u009ep\u009c\u009fa\u009c'],
        ['a string cut off by the next sequence', '\x1b]0;adb\x1b[m'],
        ['a sequence cut off by the next one', '\x1b[3\x1b[m'],
        ['adb starting its server', '* daemon not running; starting now at tcp:5037\n* daemon started successfully\n'],
        [
            'adb replacing a server of another version',
            "adb server version (41) doesn't match this client (36); killing...\n* daemon started successfully\n",
        ],
        ['the version line alone', "adb server version (41) doesn't match this client (36); killing...\r\n"],
        [
            'the same drawn by a Windows console',
            '\x1b[?25l* daemon\x1b[1Cnot running; \x1b[mstarting now at tcp:5037\x1b[K\r\n\x1b[?25h\x1b[2;1H* dae\x1b[mmon started successfully',
        ],
    ])('through %s, whole or in pieces', async (_name, output) => {
        for (const chunks of [[output], pieces(output)]) {
            await connect(platform);
            const terminal = start();
            channel.send('ls\r');
            await terminal.consoleReady;

            for (const chunk of chunks) terminal.output(chunk);
            await flushMicrotasks();
            expect(terminal.write).not.toHaveBeenCalled();

            // On a line of its own, as after a line of adb's.
            terminal.output('\x1b[3;1H$ ');
            await flushMicrotasks();
            expect(terminal.typed().toString()).toBe('ls\r');
        }
    });

    it.each([
        'the daemon is not running\r\n',
        '*daemon\r\n',
        '* dance\r\n',
        'adb server version 41\r\n',
        'this adb server version (41) is fine\r\n',
        'adb: device offline\r\n',
        '* \r\n',
        '* daemon started successfully\r\ngeneric:/ $ ',
        '\u00e9',
        '\u20ac',
    ])('until text such as %j, whole or in pieces', async (output) => {
        for (const chunks of [[output], pieces(output)]) {
            await connect(platform);
            const terminal = start();
            channel.send('ls\r');
            await terminal.consoleReady;

            for (const chunk of chunks) terminal.output(chunk);
            await flushMicrotasks();

            expect(terminal.typed().toString()).toBe('ls\r');
        }
    });

    it('and gives up, typing all of it, on an escape sequence that does not end', async () => {
        const terminal = start();
        channel.send('ls\r');
        await terminal.consoleReady;

        terminal.output(`\x1b]0;${'x'.repeat(4_000)}`);
        await flushMicrotasks();
        expect(terminal.write).not.toHaveBeenCalled();

        terminal.output('x'.repeat(200));
        await flushMicrotasks();
        expect(terminal.typed().toString()).toBe('ls\r');
    });

    it.each<[string, () => Uint8Array, () => void]>([
        ['5 seconds', () => Uint8Array.of(0x1b, 0xff, 0x00), () => vi.advanceTimersByTime(HOLD_MS)],
        ['64 KiB', () => new Uint8Array(HOLD_BYTES).fill(0xff), () => {}],
    ])('up to %s, also before any output at all', async (_name, frame, reachLimit) => {
        const terminal = start();
        const bytes = frame();

        channel.send(bytes);
        reachLimit();
        expect(terminal.write).toHaveBeenCalledTimes(1);
        // On Windows node-pty queues it until the first output.
        expect(terminal.typed()).toHaveLength(platform === 'win32' ? 0 : bytes.length);

        // There the write runs in node-pty's own event: a throw is an uncaught exception, which ends the server.
        await expect(firstOutput(terminal)).resolves.toBeUndefined();
        expect(terminal.typed().equals(Buffer.from(bytes))).toBe(true);
    });

    it('for five seconds at most, so that a silent shell takes keys', async () => {
        const terminal = start();
        await terminal.consoleReady;
        channel.send('a');
        vi.advanceTimersByTime(HOLD_MS - 1);
        expect(terminal.write).not.toHaveBeenCalled();

        vi.advanceTimersByTime(1);
        expect(terminal.typed().toString()).toBe('a');
        channel.send('b');
        expect(terminal.typed().toString()).toBe('ab');

        await prompt(terminal);
        expect(terminal.typed().toString()).toBe('ab');
    });

    it('up to 64 KiB, and then lets all of it through', async () => {
        const terminal = start();
        await terminal.consoleReady;
        flushOutput();
        const almost = 'x'.repeat(HOLD_BYTES - 1);
        channel.send(almost);
        expect(terminal.write).not.toHaveBeenCalled();

        channel.send('y');
        expect(vi.getTimerCount(), 'the timer of the hold').toBe(0);
        channel.send('z');

        expect(terminal.typed().toString()).toBe(`${almost}yz`);
    });

    it.each<[string, (terminal: FakePty) => void]>([
        ['a stop', () => channel.send(control('stop'))],
        ['a closed channel', () => channel.close()],
        ['a lost connection', () => browserSocket.close()],
        ['the exit of the process', (terminal) => terminal.exit(1)],
    ])('and drops it on %s', async (_name, end) => {
        const terminal = start();
        await terminal.consoleReady;
        flushOutput();
        channel.send('rm x\r');
        expect(vi.getTimerCount(), 'the timer of the hold').toBe(1);

        end(terminal);
        expect(vi.getTimerCount()).toBe(0);
        terminal.output('$ ');
        await flushMicrotasks();
        vi.advanceTimersByTime(2 * HOLD_MS);

        expect(terminal.write).not.toHaveBeenCalled();
    });

    it('and drops it on an exit that still has output to send', async () => {
        const terminal = start();
        await terminal.consoleReady;
        flushOutput();
        channel.send('rm x\r');
        terminal.output('\x1b[m');
        expect(vi.getTimerCount(), 'the hold and the output').toBe(2);

        terminal.exit(1);

        expect(vi.getTimerCount(), 'only the output').toBe(1);
        flushOutput();
        expect(closed).toHaveBeenCalledWith(4500);
        expect(terminal.write).not.toHaveBeenCalled();
    });
});

/** One log line, with the code of the error and nothing that was typed. */
function expectLogged(code: string): void {
    const lines = [...logWarn.mock.calls, ...logError.mock.calls].map((args) => args.map(String).join(' '));
    expect(lines).toEqual([expect.stringContaining(code)]);
    expect(lines.join()).not.toContain(TYPED);
}

describe('RemoteShell on win32 listens for errors on the input socket of node-pty', () => {
    beforeEach(() => connect('win32'));

    it.each(['at the spawn', 'at the prompt'])(
        'and closes that one shell, and says so, when input fails while it runs: %s',
        async (when) => {
            const terminal = when === 'at the spawn' ? start() : await startWithPrompt();
            const reasons: string[] = [];
            channel.addEventListener('close', ({ reason }) => reasons.push(reason));
            const other = new SocketEnd();
            RemoteShell.processRequest(other as unknown as WS, { action: ACTION.SHELL } as never);
            other.dispatchEvent(new MessageEvent('message', { data: control('start') }));
            const second = terminals[1]!;
            await prompt(second);

            expect(() => terminal.failInput('EPIPE')).not.toThrow();

            expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
            expect(reasons).toEqual(["the shell's terminal has failed; close this window and open the shell again"]);
            expect(terminal.kill).toHaveBeenCalledTimes(1);
            expectLogged('EPIPE');
            // What node-pty reports afterwards changes nothing.
            terminal.exit(1);
            expect(terminal.kill).toHaveBeenCalledTimes(1);
            expect(closed).toHaveBeenCalledTimes(1);
            // The other shell goes on.
            other.dispatchEvent(new MessageEvent('message', { data: 'ls\r' }));
            expect(second.typed().toString()).toBe('ls\r');
            expect(second.kill).not.toHaveBeenCalled();
            other.close();
        },
    );

    it.each<[string, () => void]>([
        ['stopped', () => channel.send(control('stop'))],
        ['closed', () => channel.close()],
        ['lost', () => browserSocket.close()],
    ])('and only logs it once the shell is %s', async (_name, end) => {
        const terminal = await startWithPrompt();
        end();
        closed.mockReset();

        expect(() => terminal.failInput('EOF')).not.toThrow();

        expectLogged('EOF');
        expect(closed).not.toHaveBeenCalled();
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it('and only logs it after the exit event', async () => {
        const terminal = await startWithPrompt();
        terminal.exit(0);

        expect(() => terminal.failInput('EOF')).not.toThrow();

        expectLogged('EOF');
        await waitFor(() => expect(closed).toHaveBeenCalled());
        expect(closed.mock.calls).toEqual([[1000]]);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it('and leaves the end to the exit event when the process has already ended', async () => {
        const terminal = await startWithPrompt();
        terminal.processEnds(1);

        expect(() => terminal.failInput('EOF')).not.toThrow();

        expectLogged('EOF');
        expect(closed).not.toHaveBeenCalled();
        expect(terminal.kill).not.toHaveBeenCalled();
        terminal.exit(1);
        await waitFor(() => expect(closed).toHaveBeenCalled());
        expect(closed.mock.calls).toEqual([[4500]]);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it.each(['while it runs', 'after its end'])('and logs and ends once when two errors come %s', async (when) => {
        const terminal = await startWithPrompt();
        if (when === 'after its end') channel.close();

        terminal.failInput('EPIPE');
        terminal.failInput('EOF');

        expectLogged('EPIPE');
        expect(closed).toHaveBeenCalledTimes(1);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it.each<[string, unknown]>([
        ['no agent', undefined],
        ['an agent without that socket', {}],
        ['something else in its place', { inSocket: {} }],
    ])('but works without it when node-pty has %s', async (_name, agent) => {
        pty.spawn.mockImplementation(() => {
            const terminal = Object.assign(new FakePty(), { _agent: agent });
            terminals.push(terminal);
            return terminal;
        });

        const terminal = await startWithPrompt();
        channel.send('ls\r');

        expect(terminal.typed().toString()).toBe('ls\r');
        await waitFor(() => expect(received).toContain('$ '));
        expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('no input socket'));
        channel.send(control('stop'));
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });
});

describe.each(PLATFORMS)('RemoteShell listens for errors on the output of node-pty on %s', (platform) => {
    beforeEach(() => connect(platform));

    /** Before the output socket is connected, which only Windows has to wait for, and after it. */
    async function open(when: string): Promise<FakePty> {
        return when === 'before' ? start() : await startWithPrompt();
    }

    it.each(['before', 'after'].flatMap((when) => ['ENOENT', 'EPIPE', 'ECONNRESET'].map((code) => [code, when])))(
        'and closes that one shell, and says so, for %s %s the connect',
        async (code, when) => {
            const terminal = await open(when!);
            const reasons: string[] = [];
            channel.addEventListener('close', ({ reason }) => reasons.push(reason));

            expect(() => terminal.failOutput(code!)).not.toThrow();

            expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
            expect(reasons).toEqual(["the shell's terminal has failed; close this window and open the shell again"]);
            expect(terminal.kill).toHaveBeenCalledTimes(1);
            expectLogged(code!);
            terminal.exit(1);
            expect(terminal.kill).toHaveBeenCalledTimes(1);
            expect(closed).toHaveBeenCalledTimes(1);
        },
    );

    it.each(['before', 'after'].flatMap((when) => ['EIO', 'EAGAIN'].map((code) => [code, when])))(
        'but leaves %s %s the connect, which comes with an ordinary exit, to the exit event',
        async (code, when) => {
            const terminal = await open(when!);

            expect(() => terminal.failOutput(code!)).not.toThrow();
            expect(closed).not.toHaveBeenCalled();
            expect(terminal.kill).not.toHaveBeenCalled();
            terminal.exit(3);

            await waitFor(() => expect(closed).toHaveBeenCalled());
            expect(closed.mock.calls).toEqual([[4500]]);
            expect(logWarn).not.toHaveBeenCalled();
            expect(logError).not.toHaveBeenCalled();
        },
    );

    it('and only logs it after our own end', async () => {
        const terminal = await startWithPrompt();
        channel.close();

        expect(() => terminal.failOutput('EPIPE')).not.toThrow();

        expectLogged('EPIPE');
        expect(closed).toHaveBeenCalledTimes(1);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it('but works without it when the terminal has no such method', async () => {
        pty.spawn.mockImplementation(() => {
            const terminal = Object.assign(new FakePty(), { on: undefined });
            terminals.push(terminal);
            return terminal;
        });

        const terminal = await startWithPrompt();
        channel.send('ls\r');

        expect(terminal.typed().toString()).toBe('ls\r');
        expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('no output socket'));
    });
});

describe('RemoteShell on win32 listens for errors on the output worker of node-pty', () => {
    beforeEach(() => connect('win32'));

    it.each(['before', 'after'])('and closes that one shell for an error %s the connect', async (when) => {
        const terminal = when === 'before' ? start() : await startWithPrompt();

        expect(() => terminal.failWorker('EPIPE')).not.toThrow();

        expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expectLogged('EPIPE');
    });

    it('and logs and ends once when all three places fail', async () => {
        const terminal = await startWithPrompt();

        terminal.failWorker('EPIPE');
        terminal.failOutput('ECONNRESET');
        terminal.failInput('EOF');

        expectLogged('EPIPE');
        expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it.each(['failOutput', 'failWorker'] as const)(
        'and closes the shell itself when %s comes for an ended process whose output never connected',
        (fail) => {
            const terminal = start();
            terminal.processEnds(1);

            // node-pty has no exit event for this one.
            terminal[fail]('ENOENT');

            expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
            expectLogged('ENOENT');
        },
    );

    it.each(['failOutput', 'failWorker'] as const)(
        'and leaves the end to the exit event when %s comes for an ended process whose output is connected',
        async (fail) => {
            const terminal = await startWithPrompt();
            terminal.processEnds(1);

            terminal[fail]('EPIPE');

            expect(closed).not.toHaveBeenCalled();
            terminal.exit(1);
            await waitFor(() => expect(closed).toHaveBeenCalled());
            expect(closed.mock.calls).toEqual([[4500]]);
            expectLogged('EPIPE');
            expect(terminal.kill).toHaveBeenCalledTimes(1);
        },
    );

    it('and takes the code of the old WinPTY for a process that runs as one', async () => {
        const terminal = await startWithPrompt();
        terminal.processEnds(259);

        terminal.failInput('EPIPE');

        expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });

    it.each<[string, (agent: object) => object]>([
        ['no worker connection', (agent) => ({ ...agent, _conoutSocketWorker: undefined })],
        ['no worker in it', (agent) => ({ ...agent, _conoutSocketWorker: {} })],
        ['something else in its place', (agent) => ({ ...agent, _conoutSocketWorker: { _worker: {} } })],
    ])('but works without it when node-pty has %s', async (_name, change) => {
        pty.spawn.mockImplementation(() => {
            const terminal = new FakePty();
            terminal._agent = change(terminal._agent as object);
            terminals.push(terminal);
            return terminal;
        });

        const terminal = await startWithPrompt();
        channel.send('ls\r');

        expect(terminal.typed().toString()).toBe('ls\r');
        expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('no output worker'));
        channel.send(control('stop'));
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });
});

describe('RemoteShell that cannot start', () => {
    beforeEach(() => connect('linux'));

    it('logs what kind of error it was, and not its text', async () => {
        pty.spawn.mockImplementation(() => {
            throw new TypeError(`cannot run: ${TYPED}`);
        });

        channel.send(control('start'));

        await waitFor(() => expect(logError).toHaveBeenCalled());
        expectLogged('TypeError');
        expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
    });

    it('logs the kind alone when adb is stopped, whose error quotes the arguments, and starts nothing', async () => {
        const allowAdb = managers.get('linux')!.keepStopped();
        channel.send(control('start', { udid: TYPED }));
        allowAdb();

        await waitFor(() => expect(closed).toHaveBeenCalled());
        expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
        expect(pty.spawn).not.toHaveBeenCalled();
        expectLogged('the shell cannot start: AdbExecError stopped');
    });
});

// Both can ask for the end of one terminal: the stop of adb through what it tracks,
// a failure through its listener. Then comes the exit, which on Windows asks as well.
describe.each([
    ['linux', 'failOutput'],
    ['win32', 'failOutput'],
    ['win32', 'failInput'],
    ['win32', 'failWorker'],
] as const)('RemoteShell on %s ends once for %s and a stop of adb together', (platform, fail) => {
    /** A started shell, and the kill that a stop of adb has for it. */
    async function startTracked(): Promise<{ terminal: FakePty; stopKills: () => void }> {
        await connect(platform);
        const track = vi.spyOn(managers.get(platform)!, 'track');
        const terminal = await startWithPrompt();
        const [client] = track.mock.calls[0]!;
        track.mockRestore();
        return { terminal, stopKills: () => client.kill() };
    }

    it('the failure first', async () => {
        const { terminal, stopKills } = await startTracked();

        terminal[fail]('EPIPE');
        stopKills();
        terminal.exit(1);

        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(closed.mock.calls).toEqual([[SHELL_FAILED]]);
        expectLogged('EPIPE');
    });

    it('the stop first', async () => {
        const { terminal, stopKills } = await startTracked();

        stopKills();
        terminal[fail]('EPIPE');
        expect(closed).not.toHaveBeenCalled();
        terminal.exit(1);

        await waitFor(() => expect(closed).toHaveBeenCalled());
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(closed.mock.calls).toEqual([[4500]]);
        expectLogged('EPIPE');
    });

    it('a failure that the kill of the stop brings itself', async () => {
        const { terminal, stopKills } = await startTracked();
        terminal.kill.mockImplementation(() => terminal[fail]('EPIPE'));

        expect(stopKills).not.toThrow();
        terminal.exit(1);

        await waitFor(() => expect(closed).toHaveBeenCalled());
        expect(terminal.kill).toHaveBeenCalledTimes(1);
        expect(closed.mock.calls).toEqual([[4500]]);
        expectLogged('EPIPE');
    });
});

describe('RemoteShell output on linux', () => {
    beforeEach(() => connect('linux'));

    it('keeps a character whole when its bytes come in two outputs', async () => {
        const terminal = start();
        const euro = Buffer.from('€');

        terminal.output(euro.subarray(0, 1));
        terminal.output(euro.subarray(1));

        await waitFor(() => expect(received).not.toBe(''));
        expect(received).toBe('€');
    });
});

describe.each(PLATFORMS)('RemoteShell resize on %s', (platform) => {
    beforeEach(() => connect(platform));

    it('reaches the terminal with the right numbers and types nothing', async () => {
        const terminal = await startWithPrompt();

        channel.send(control('resize', { rows: 31, cols: 114 }));

        expect(terminal.resized.mock.calls).toEqual([[114, 31]]);
        expect(terminal.write).not.toHaveBeenCalled();
    });

    it('accepts the limits, 1 and 1000', async () => {
        const terminal = await startWithPrompt();

        channel.send(control('resize', { rows: 1, cols: 1000 }));
        channel.send(control('resize', { rows: 1000, cols: 1 }));

        expect(terminal.resized.mock.calls).toEqual([
            [1000, 1],
            [1, 1000],
        ]);
    });

    it.each([
        ['a string', { rows: '31', cols: 114 }],
        ['a huge number', { rows: 31, cols: 1e9 }],
        ['just past the limit', { rows: 1001, cols: 114 }],
        ['zero', { rows: 0, cols: 114 }],
        ['a negative number', { rows: 31, cols: -1 }],
        ['a fraction', { rows: 31.5, cols: 114 }],
        ['null, which is how NaN travels', { rows: null, cols: 114 }],
        ['a missing value', { rows: 31 }],
    ])('ignores %s, without typing the message', async (_name, size) => {
        const terminal = await startWithPrompt();

        channel.send(control('resize', size));

        expect(terminal.resized).not.toHaveBeenCalled();
        expect(terminal.write).not.toHaveBeenCalled();
    });

    it('logs a resize that throws and keeps the session', async () => {
        const terminal = await startWithPrompt();
        terminal.resized.mockImplementation(() => {
            throw new Error(EXITED);
        });

        channel.send(control('resize', { rows: 31, cols: 114 }));
        await flushMicrotasks();

        expect(logError).toHaveBeenCalledWith(expect.stringContaining(EXITED));
        channel.send('ls\r');
        expect(terminal.write).toHaveBeenCalledWith('ls\r');
    });

    it('sent before the first output is applied after it, at the latest size', async () => {
        const terminal = start();

        channel.send(control('resize', { rows: 31, cols: 114 }));
        channel.send(control('resize', { rows: 40, cols: 120 }));
        expect(terminal.resized).not.toHaveBeenCalled();
        await firstOutput(terminal);

        expect(terminal.resized.mock.calls).toEqual([[120, 40]]);
    });

    it('sent before the first output cannot throw inside the data event of node-pty', async () => {
        const terminal = start();
        terminal.resized.mockImplementation(() => {
            throw new Error(EXITED);
        });
        channel.send(control('resize', { rows: 31, cols: 114 }));

        // On Windows a throw here is an uncaught exception, which exits the server.
        await expect(firstOutput(terminal)).resolves.toBeUndefined();

        expect(logError).toHaveBeenCalledWith(expect.stringContaining(EXITED));
    });

    it('held for the first output is dropped when the session ends first', async () => {
        const terminal = start();
        channel.send(control('resize', { rows: 31, cols: 114 }));

        channel.send(control('stop'));
        await firstOutput(terminal);

        expect(terminal.resized).not.toHaveBeenCalled();
    });
});

describe.each(PLATFORMS)('RemoteShell start on %s', (platform) => {
    beforeEach(() => connect(platform));

    it('opens the terminal at the size the browser asked for', () => {
        start({ rows: 31, cols: 114 });

        expect(pty.spawn.mock.calls[0]?.[2]).toMatchObject({ cols: 114, rows: 31 });
    });

    it.each([
        ['strings', { rows: '31', cols: '114' }, { cols: 80, rows: 24 }],
        ['out-of-range numbers', { rows: 0, cols: 1e9 }, { cols: 80, rows: 24 }],
        ['no size at all', {}, { cols: 80, rows: 24 }],
        ['one bad value', { rows: 31, cols: 1.5 }, { cols: 80, rows: 31 }],
    ])('falls back to 80x24 for %s', (_name, size, expected) => {
        start(size);

        expect(pty.spawn.mock.calls[0]?.[2]).toMatchObject(expected);
    });

    it('is ignored, and logged, once the shell runs', async () => {
        const terminal = await startWithPrompt();

        channel.send(control('start', { rows: 31, cols: 114 }));

        expect(terminals).toHaveLength(1);
        expect(terminal.write).not.toHaveBeenCalled();
        expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('already started'));
        channel.close();
        expect(terminal.kill).toHaveBeenCalledTimes(1);
    });
});

describe.each(PLATFORMS)('RemoteShell types what the user sent on %s', (platform) => {
    beforeEach(() => connect(platform));

    it.each([
        '{"type":"resize"}',
        '{"type":"resize","rows":31,"cols":114}',
        '{"type":"shell"}',
        '{"type":"shell","data":null}',
        '{"type":"shell","data":{"type":"stop"}}',
        '{"id":1,"type":"shell","data":{"type":"restart"}}',
        '{"id":1,"type":"other","data":{"type":"stop"}}',
        '{"id":1,"type":"shell","data":{"type":"stop"}}\r',
        '{"a":1}',
        '{',
        '{}',
    ])('%j goes to the terminal unchanged', async (text) => {
        const terminal = await startWithPrompt();

        channel.send(text);

        expect(terminal.write.mock.calls).toEqual([[text]]);
        expect(terminal.resized).not.toHaveBeenCalled();
        expect(terminal.kill).not.toHaveBeenCalled();
    });

    it('passes a binary frame through untouched, even one that spells a control message', async () => {
        const terminal = await startWithPrompt();
        const bytes = new TextEncoder().encode(control('stop'));

        channel.send(bytes);

        expect(terminal.write).toHaveBeenCalledTimes(1);
        const written = terminal.write.mock.calls[0]?.[0];
        expect(Buffer.isBuffer(written), 'node-pty on Windows cannot write an ArrayBuffer').toBe(true);
        expect(written).toEqual(Buffer.from(bytes));
        expect(terminal.typed()).toEqual(Buffer.from(bytes));
        expect(terminal.kill).not.toHaveBeenCalled();
    });

    it('passes on a binary frame sent before the first output', async () => {
        const terminal = start();
        const bytes = Uint8Array.of(0x1b, 0x5b, 0x4d, 0x20, 0xff, 0x00);

        channel.send(bytes);
        expect(terminal.typed()).toHaveLength(0);

        // Held until the prompt. A hold that ends before any output is tested with the hold itself.
        await prompt(terminal);
        expect(terminal.write.mock.calls).toEqual([[Buffer.from(bytes)]]);
        expect(terminal.typed()).toEqual(Buffer.from(bytes));
    });

    // A multiplexed channel delivers ArrayBuffers, a direct socket any of ws's own
    // types; the views stand for a frame that shares its memory with others.
    it.each<[string, () => unknown]>([
        ['an ArrayBuffer', () => Uint8Array.of(1, 2, 3).buffer],
        ['a Buffer', () => Buffer.from([1, 2, 3])],
        ['a list of fragments', () => [Buffer.from([1]), Buffer.from([2, 3])]],
        ['a view into the middle of a larger buffer', () => Uint8Array.of(9, 9, 1, 2, 3, 9).subarray(2, 5)],
        ['a DataView into a larger buffer', () => new DataView(Uint8Array.of(9, 1, 2, 3, 9).buffer, 1, 3)],
    ])('writes %s as a Buffer of exactly its own bytes', async (_name, frame) => {
        const socket = new SocketEnd();
        RemoteShell.processRequest(socket as unknown as WS, { action: ACTION.SHELL } as never);
        socket.dispatchEvent(new MessageEvent('message', { data: control('start') }));
        const terminal = terminals[0]!;
        await prompt(terminal);

        socket.dispatchEvent(new MessageEvent('message', { data: frame() }));

        expect(terminal.write).toHaveBeenCalledTimes(1);
        const written = terminal.write.mock.calls[0]?.[0];
        expect(Buffer.isBuffer(written)).toBe(true);
        expect(written).toEqual(Buffer.from([1, 2, 3]));
        expect(terminal.typed()).toEqual(Buffer.from([1, 2, 3]));
        socket.close();
    });

    it('logs a write that throws and keeps the session', async () => {
        const terminal = await startWithPrompt();
        terminal.write.mockImplementationOnce(() => {
            throw new Error('write after end');
        });

        channel.send('lost');
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('write to the terminal failed (Error'));
        expect(JSON.stringify(logError.mock.calls)).not.toContain('write after end');

        channel.send('ls\r');
        expect(terminal.typed().toString()).toBe('ls\r');
        expect(closed).not.toHaveBeenCalled();
        expect(terminal.kill).not.toHaveBeenCalled();
    });
});
