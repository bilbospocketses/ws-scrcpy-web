import type { IPty } from 'node-pty';
import * as os from 'os';
import type WS from 'ws';
import { ACTION } from '../../../common/Action';
import { ChannelCode } from '../../../common/ChannelCode';
import { SHELL_FAILED } from '../../../common/ShellCloseCode';
import type { Multiplexer } from '../../../packages/multiplexer/Multiplexer';
import type { Message } from '../../../types/Message';
import type { XtermClientMessage, XtermServiceParameters } from '../../../types/XtermMessage';
import { AdbDaemonManager } from '../../AdbDaemonManager';
import { adbFailureReason } from '../../adbFailure';
import { Config } from '../../Config';
import { Logger } from '../../Logger';
import { Mw, type RequestParameters } from '../../mw/Mw';
import { getNodePty } from '../../NodePtyResolver';
import { describeError } from '../../services/connectionGuard';
import { closeReason } from '../../util/closeReason';
import { FirstText } from './FirstText';

const OS_WINDOWS = os.platform() === 'win32';
const USE_BINARY = !OS_WINDOWS;
const EVENT_TYPE_SHELL = 'shell';
const CONTROL_TYPES: ReadonlySet<unknown> = new Set<XtermClientMessage['type']>(['start', 'resize', 'stop']);

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const MAX_TERMINAL_SIDE = 1000;

/** The shell window shows this to the user. */
const TERMINAL_FAILED_REASON = "the shell's terminal has failed; close this window and open the shell again";

const CANNOT_START = 'the shell cannot start';
/** For an error whose text is not for the user: it can quote the message, or hold a path. */
const SEE_LOG = `${CANNOT_START}; the server's log says more`;

/** How long, and how much of, what the user types is held for the device's first text. */
const INPUT_HOLD_MS = 5_000;
const INPUT_HOLD_LENGTH = 64 * 1024;

/**
 * The terminal's own answer when it is asked for its device attributes
 * (`ESC [ c`). No key sends it. It is never held: newer Windows console hosts
 * are said to ask at their start and to wait for it before they start adb.
 * Unproven: the host measured here, Windows 11 build 26300, does not ask.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the answer starts with ESC
const DEVICE_ATTRIBUTES = /^\x1b\[\?\d+(?:;\d+)*c$/;

/** Whether a value off the wire is a usable number of rows or columns. */
function isTerminalSide(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_TERMINAL_SIDE;
}

/**
 * A frame as node-pty can write it. On Windows it hands the data to
 * net.Socket.write as it is, which throws for a bare ArrayBuffer, the type every
 * binary frame of a multiplexed channel has.
 */
function toTerminalInput(frame: WS.Data | ArrayBufferView): string | Buffer {
    if (typeof frame === 'string') {
        return frame;
    }
    if (Array.isArray(frame)) {
        return Buffer.concat(frame);
    }
    if (ArrayBuffer.isView(frame)) {
        return Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
    }
    return Buffer.from(frame);
}

/** What node-pty 1.1.0 keeps to itself on Windows, and what is read of it here. */
interface WindowsTerminal {
    _agent?: {
        /** The socket input is written to. */
        inSocket?: Partial<NodeJS.EventEmitter>;
        /** The connection to the thread that reads the console's output, and that thread. */
        _conoutSocketWorker?: { _worker?: Partial<NodeJS.EventEmitter> };
        /** Set the moment the process has ended, a second or more before the exit event. */
        exitCode?: number;
    };
}

// #29 — allowlist of environment variables the device-shell PTY (the adb client
// + the terminal) legitimately needs. Everything else in the server's
// process.env — which may carry app/user secrets — is dropped rather than handed
// to the shell. Matched case-insensitively (Windows uses `Path`, `SystemRoot`, …).
const SHELL_ENV_ALLOW: readonly string[] = OS_WINDOWS
    ? [
          'PATH',
          'SYSTEMROOT',
          'WINDIR',
          'TEMP',
          'TMP',
          'USERPROFILE',
          'HOMEDRIVE',
          'HOMEPATH',
          'COMSPEC',
          'PATHEXT',
          'APPDATA',
          'LOCALAPPDATA',
          'NUMBER_OF_PROCESSORS',
          'PROCESSOR_ARCHITECTURE',
          'ANDROID_USER_HOME',
          'ANDROID_SDK_HOME',
          'ANDROID_ADB_SERVER_PORT',
          'ANDROID_ADB_SERVER_SOCKET',
      ]
    : [
          'PATH',
          'HOME',
          'USER',
          'LOGNAME',
          'SHELL',
          'LANG',
          'LC_ALL',
          'LC_CTYPE',
          'TMPDIR',
          'ANDROID_USER_HOME',
          'ANDROID_SDK_HOME',
          'ANDROID_ADB_SERVER_PORT',
          'ANDROID_ADB_SERVER_SOCKET',
      ];

/**
 * Build a minimal environment for the device-shell PTY instead of inheriting the
 * server's full `process.env` (#29). Only OS/adb essentials pass through; the
 * terminal vars are set explicitly.
 */
export function buildShellEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
    const allow = new Set(SHELL_ENV_ALLOW);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(source)) {
        if (value !== undefined && allow.has(key.toUpperCase())) {
            env[key] = value;
        }
    }
    env['TERM'] = 'xterm-256color';
    env['COLORTERM'] = 'truecolor';
    return env;
}

/** Windows' own exit code of a process that still runs. The old WinPTY passes it on. */
const STILL_ACTIVE = 259;

/** Errors of the output that end nothing, as in node-pty's own Unix code: on Linux EIO comes with every ordinary exit. */
const ORDINARY_OUTPUT_ERRORS: ReadonlySet<string | undefined> = new Set(['EIO', 'EAGAIN']);

class NodePtyMissing extends Error {}

export class RemoteShell extends Mw {
    public static readonly TAG = 'RemoteShell';
    private static readonly log = Logger.for('RemoteShell');
    private term?: IPty | undefined;
    private initialized = false;
    // node-pty on Windows queues a resize made before the first output and runs
    // it later, inside its own data event, where a throw (the process has
    // already exited) is an uncaught exception and ends the server. So the
    // latest size waits here until that output has been handled.
    private awaitingFirstOutput = false;
    private heldSize: { cols: number; rows: number } | undefined;
    // adb throws away input it finds when it switches its terminal to raw mode,
    // so what is typed before that waits here. The device's first text is the
    // sign that it is done; the first output of all is not, as on Windows that is
    // the console's own. Undefined once the shell takes input.
    private heldInput: Array<string | Buffer> | undefined;
    private heldLength = 0;
    private holdTimer: NodeJS.Timeout | undefined;
    /** Looks for that text; undefined once it is found. */
    private firstText: FirstText | undefined;
    private timeoutString: NodeJS.Timeout | null = null;
    private timeoutBuffer: NodeJS.Timeout | null = null;
    private terminated = false;
    private closeCode = 1000;
    private closeReason = '';

    public static override processChannel(ws: Multiplexer, code: string): Mw | undefined {
        if (code !== ChannelCode.SHEL) {
            return;
        }
        return new RemoteShell(ws);
    }

    public static override processRequest(ws: WS, params: RequestParameters): RemoteShell | undefined {
        if (params.action !== ACTION.SHELL) {
            return;
        }
        return new RemoteShell(ws);
    }

    constructor(protected override ws: WS | Multiplexer) {
        super(ws);
    }

    public createTerminal(params: XtermServiceParameters): IPty {
        const handle = getNodePty();
        if (!handle?.available || !handle.pty) {
            throw new NodePtyMissing(`node-pty not available: ${handle?.reason ?? 'resolver did not run'}`);
        }
        const env = buildShellEnv();
        const cols = isTerminalSide(params.cols) ? params.cols : DEFAULT_COLS;
        const rows = isTerminalSide(params.rows) ? params.rows : DEFAULT_ROWS;
        const cwd = process.cwd();
        // v0.1.12: resolve adb via Config.adbPath instead of bare 'adb.exe'.
        // Same family of bug as the v0.1.4 AdbClient bare-'adb' issue and
        // the v0.1.9 scrcpy-server `dist/assets/` path issue — `pty.spawn`
        // here was looking up adb.exe on system PATH, which clean Win11 VMs
        // don't have. Resolves to <deps>/adb/adb.exe per the Local
        // Dependencies Only rule.
        const file = Config.getInstance().adbPath;
        const args = ['-s', params.udid, 'shell'];
        try {
            AdbDaemonManager.assertMayRun(file, args);
        } catch (err) {
            // The window shows this. The error's own message is not for the user: it holds the command and a path.
            this.ws.close(SHELL_FAILED, closeReason(adbFailureReason(err)));
            throw err;
        }
        const term = handle.pty.spawn(file, args, {
            name: 'xterm-256color',
            cols,
            rows,
            cwd,
            env,
            encoding: null,
        });
        // First the terminal, which the two below compare with or end. Then the errors: a
        // kill can bring one, so they are listened for before anything can ask for a kill.
        this.term = term;
        this.watchForErrors(term);
        // Through endTerminal, so that the stop of adb, a failure, a release and the exit end it
        // once between them: on Windows a second kill can close the same console twice.
        AdbDaemonManager.track(
            { pid: term.pid, kill: () => this.endTerminal() },
            new Promise<void>((resolve) => term.onExit(() => resolve())),
        );
        const send = USE_BINARY ? this.bufferUtf8(5) : this.buffer(5);
        // @ts-expect-error node-pty docs are incorrect for `encoding: null` — data is actually a Buffer, not a string
        term.onData(send);
        this.awaitingFirstOutput = true;
        this.heldInput = [];
        this.firstText = new FirstText();
        // A shell that prints nothing must still take input.
        this.holdTimer = setTimeout(() => this.typeHeldInput(), INPUT_HOLD_MS);
        // Both wait for a microtask: node-pty turns ready in a later listener of this same event.
        term.onData((data) => {
            if (this.awaitingFirstOutput) {
                this.awaitingFirstOutput = false;
                queueMicrotask(() => this.applyHeldSize());
            }
            if (this.firstText?.begunBy(data)) {
                this.firstText = undefined;
                queueMicrotask(() => this.typeHeldInput());
            }
        });
        term.onExit(({ exitCode: code }) => {
            if (OS_WINDOWS) {
                // Only kill() makes node-pty stop the worker thread that reads the
                // console's output; an exit by itself leaves it running (measured
                // on Windows 11 build 26300, node-pty 1.1.0). The console host
                // process stays either way, until this server ends. kill() also
                // signals the pid here, up to 5 s later, when it may belong to
                // another process: accepted, as nothing else stops the worker.
                this.endTerminal();
            } else {
                // Here kill() does nothing but signal the pid, so the same risk
                // would buy nothing.
                this.term = undefined;
                this.takeHeldInput();
            }
            if (code === 0) {
                this.closeCode = 1000;
            } else {
                this.closeCode = 4500;
            }
            this.closeReason = closeReason(`[${[RemoteShell.TAG]}] terminal process exited with code: ${code}`);
            if (this.timeoutString || this.timeoutBuffer) {
                this.terminated = true;
            } else {
                this.ws.close(this.closeCode, this.closeReason);
            }
        });
        return term;
    }

    /**
     * Listen for errors in the places where node-pty leaves them unheard, so
     * that they end this one shell. The output socket is reached through the
     * terminal's own `on`; what Windows has besides is not part of node-pty's
     * API, so a version without it gets a working shell and a log line.
     *
     * Measured, on Windows 11 build 26300 with node-pty 1.1.0: a large input that
     * is still on its way when a shell is closed fails. The output and its worker
     * are here from reading node-pty's source; no run has shown them to fail.
     */
    private watchForErrors(term: IPty): void {
        const { _agent: agent } = term as WindowsTerminal;
        const output = term as unknown as Partial<NodeJS.EventEmitter>;
        let connected = false;
        let failed = false;
        const listen = (place: string, emitter?: Partial<NodeJS.EventEmitter>): void => {
            if (typeof emitter?.on !== 'function') {
                RemoteShell.log.warn(`node-pty has no ${place} where it used to; its errors are not listened for`);
                return;
            }
            emitter.on('error', (error: NodeJS.ErrnoException) => {
                if (failed || (emitter === output && ORDINARY_OUTPUT_ERRORS.has(error.code))) {
                    return;
                }
                failed = true;
                // The exit event of a process that has ended comes from the output
                // socket, so only once that is connected.
                const exitCode = agent?.exitCode;
                const exitEventComes = connected && exitCode !== undefined && exitCode !== STILL_ACTIVE;
                // Our own end, and the exit event, take the terminal before anything else.
                const running = this.term === term && !exitEventComes;
                // Only the code: the place in Node.js says nothing more, and the text could quote the input.
                const code = error.code ?? error.name;
                RemoteShell.log.warn(`${place} failed ${running ? 'while the shell ran' : 'after its end'} (${code})`);
                if (running) {
                    this.endTerminal();
                    this.ws.close(SHELL_FAILED, TERMINAL_FAILED_REASON);
                }
            });
        };
        listen('output socket', output);
        if (OS_WINDOWS) {
            output.on?.('connect', () => {
                connected = true;
            });
            listen('input socket', agent?.inSocket);
            listen('output worker', agent?._conoutSocketWorker?._worker);
        }
    }

    protected onSocketMessage(event: WS.MessageEvent): void | Promise<void> {
        if (!this.initialized) {
            return this.handleMessage(JSON.parse(event.data.toString()) as Message);
        }
        const control = RemoteShell.parseControl(event.data);
        if (control) {
            return this.handleMessage(control);
        }
        this.type(event.data);
    }

    /**
     * Once the shell runs, the user's keystrokes and pastes share the channel
     * with the client's control messages. Only a text frame with the whole shape
     * of a control message is one; any other JSON is something the user typed.
     */
    private static parseControl(frame: WS.Data): Message | undefined {
        if (typeof frame !== 'string' || !frame.startsWith('{') || !frame.endsWith('}')) {
            return undefined;
        }
        let message: Partial<Message>;
        try {
            message = JSON.parse(frame);
        } catch {
            return undefined;
        }
        const isControl =
            typeof message.id === 'number' &&
            message.type === EVENT_TYPE_SHELL &&
            CONTROL_TYPES.has(message.data?.type);
        return isControl ? (message as Message) : undefined;
    }

    /** Give the terminal what the user typed, once the shell takes input. */
    private type(frame: WS.Data): void {
        const input = toTerminalInput(frame);
        if (input.length === 0) {
            return;
        }
        if (!this.heldInput || (typeof input === 'string' && DEVICE_ATTRIBUTES.test(input))) {
            this.writeInput(input);
            return;
        }
        this.heldInput.push(input);
        this.heldLength += input.length;
        if (this.heldLength >= INPUT_HOLD_LENGTH) {
            this.typeHeldInput();
        }
    }

    private typeHeldInput(): void {
        for (const input of this.takeHeldInput()) {
            this.writeInput(input);
        }
    }

    /** End the hold and hand over what it kept. */
    private takeHeldInput(): Array<string | Buffer> {
        const held = this.heldInput ?? [];
        this.heldInput = undefined;
        this.firstText = undefined;
        clearTimeout(this.holdTimer);
        return held;
    }

    private writeInput(input: string | Buffer): void {
        // Before the first output node-pty on Windows queues the write too, out of
        // reach of this catch, so the data must already be something it can write.
        try {
            this.term?.write(input);
        } catch (error) {
            RemoteShell.log.error(`write to the terminal failed (${describeError(error)})`);
        }
    }

    private handleMessage = async (message: Message): Promise<void> => {
        if (message.type !== EVENT_TYPE_SHELL) {
            return;
        }
        const data: XtermClientMessage = message.data as XtermClientMessage;
        const { type } = data;
        if (type === 'start') {
            if (this.initialized) {
                RemoteShell.log.warn('ignoring a start message: the shell has already started');
                return;
            }
            try {
                this.createTerminal(data);
            } catch (error) {
                // The message was fine: only this shell fails, not the connection it shares.
                // Its text is ours when node-pty is missing; any other can quote the message.
                const isMissing = error instanceof NodePtyMissing;
                RemoteShell.log.error(`the shell cannot start: ${isMissing ? error.message : describeError(error)}`);
                // Its window shows this. A channel left open would take the next key for a message it
                // cannot read, and that ends the whole connection. (Refused by a stopped adb, it is
                // closed already, and this does nothing.)
                this.ws.close(SHELL_FAILED, closeReason(isMissing ? `${CANNOT_START}: ${error.message}` : SEE_LOG));
                return;
            }
            this.initialized = true;
        }
        if (type === 'resize') {
            const { cols, rows } = data;
            if (isTerminalSide(cols) && isTerminalSide(rows)) {
                this.applySize(cols, rows);
            }
        }
        if (type === 'stop') {
            this.release();
        }
    };

    private applySize(cols: number, rows: number): void {
        if (!this.term) {
            return;
        }
        if (this.awaitingFirstOutput) {
            this.heldSize = { cols, rows };
            return;
        }
        try {
            this.term.resize(cols, rows);
        } catch (error) {
            RemoteShell.log.error(`resize to ${cols}x${rows} failed: ${(error as Error).message}`);
        }
    }

    private applyHeldSize(): void {
        const held = this.heldSize;
        this.heldSize = undefined;
        if (held) {
            this.applySize(held.cols, held.rows);
        }
    }

    // string message buffering
    private buffer(timeout: number): (data: string) => void {
        let s = '';
        return (data: string) => {
            s += data;
            if (!this.timeoutString) {
                this.timeoutString = setTimeout(() => {
                    if (this.ws.readyState === this.ws.OPEN) {
                        this.ws.send(s);
                    }
                    s = '';
                    this.timeoutString = null;
                    if (this.terminated) {
                        this.ws.close(this.closeCode, this.closeReason);
                    }
                }, timeout);
            }
        };
    }

    private bufferUtf8(timeout: number): (data: Buffer) => void {
        let buffer: Buffer[] = [];
        let length = 0;
        return (data: Buffer) => {
            buffer.push(data);
            length += data.length;
            if (!this.timeoutBuffer) {
                this.timeoutBuffer = setTimeout(() => {
                    if (this.ws.readyState === this.ws.OPEN) {
                        this.ws.send(Buffer.concat(buffer, length));
                    }
                    buffer = [];
                    this.timeoutBuffer = null;
                    length = 0;
                    if (this.terminated) {
                        this.ws.close(this.closeCode, this.closeReason);
                    }
                }, timeout);
            }
        };
    }

    /**
     * Kill the terminal, once however often this runs. A second kill can close
     * the same Windows console handle twice, so the terminal is taken first.
     *
     * node-pty on Windows queues a kill made before the first output. The console
     * writes some bytes of its own even for a process that prints nothing, so
     * that kill still runs: measured on Windows 11 build 26300, node-pty 1.1.0.
     */
    private endTerminal(): void {
        const term = this.term;
        this.term = undefined;
        this.takeHeldInput();
        if (!term) {
            return;
        }
        try {
            term.kill();
        } catch (error) {
            RemoteShell.log.error(`failed to end the terminal: ${(error as Error).message}`);
        }
    }

    /**
     * Runs more than once per session: closing a multiplexed channel emits its
     * close event at once, which releases again, and a socket's own close can
     * follow a `stop`.
     */
    public override release(): void {
        this.endTerminal();
        super.release();
        if (this.timeoutBuffer) {
            clearTimeout(this.timeoutBuffer);
        }
        if (this.timeoutString) {
            clearTimeout(this.timeoutString);
        }
    }
}
