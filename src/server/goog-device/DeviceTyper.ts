import type { ChildProcess } from 'child_process';
import { shArg } from '../security/deviceInput';

/**
 * Types a long text on a device with Android's own `input text`, one piece at a
 * time. A short one goes through scrcpy (`src/app/googDevice/textTyping.ts`).
 *
 * Why not scrcpy's inject-text message: scrcpy hands Android the key events
 * without waiting, so a long text piles up in the queue of Android's input
 * dispatcher, which drops, without a word to anyone, each key event that is ten
 * seconds old when its turn comes. `input text` waits for the app to handle each
 * event before it hands over the next, on every version of Android, and ends
 * when the last one is handled. So the end of the command says that the device
 * is through with the piece, the user's own taps and keys never wait behind more
 * than one key, and no clipboard is involved. It does not say that Android gave
 * every key to an app: `input` ignores a refusal, as when the window has closed.
 *
 * All key events of one `input text` are made when it starts, so the ten seconds
 * count for the piece as a whole. The browser keeps the pieces small enough, and
 * judges by the time each one took (`src/app/googDevice/textTyping.ts`).
 *
 * The text may be a password. It is on no command line of this machine from
 * Android 7 on, and nothing the device prints is passed on or logged, since it
 * may repeat the text: every reason given here is made of fixed words.
 */

/**
 * Whether long texts are typed at all. With `false` the browser refuses them and
 * sends only short ones, the way a page does that meets an older server.
 */
export const TYPES_LONG_TEXT = true;

/** The longest piece taken, in UTF-16 units. The browser's are at most 300 bytes. */
export const MAX_PIECE_LENGTH = 1000;

/** How much of what a failing command says is kept. */
const MAX_OUTPUT_LENGTH = 4096;

/**
 * How long after the start of a piece that was cut off, or failed, the device
 * may still be typing it: the end of adb does not end what `input` has begun. By
 * then Android drops what is left, because it is too old.
 */
export const HOLD_MS = 10_000;

/**
 * Android 7, the first where `adb shell` works without a terminal. Before it, a
 * script on standard input would be echoed, and its end would not be noticed.
 */
const SDK_STANDARD_INPUT = 24;

/** Android 6. Before it, the `input` script passes its arguments on unquoted. */
const SDK_QUOTED_ARGUMENTS = 23;
const INPUT_WITHOUT_SCRIPT =
    'CLASSPATH=/system/framework/input.jar app_process /system/bin com.android.commands.input.Input';

/** The accents Android's virtual keyboard has a dead key for. */
const DEAD_KEY = /[\u0300-\u0303\u0308]$/;

/**
 * `é` as the dead key for the accent, then `e`: Android's key map has keys for
 * these two and none for `é`. The same order as scrcpy's `KeyComposition.java`.
 */
function withDeadKeys(text: string): string {
    return Array.from(text, (character) => {
        const parts = character.normalize('NFD');
        if (parts.length < 2 || !DEAD_KEY.test(parts)) return character;
        return parts.slice(-1) + parts.slice(0, -1).normalize('NFC');
    }).join('');
}

/**
 * The device shell command that types `text`. `input` reads `%s` as a space and
 * has no way to write the two characters, so they are typed by two commands.
 */
export function inputTextCommand(
    text: string,
    { displayId = 0, sdkInt = 0 }: { displayId?: number | undefined; sdkInt?: number | undefined } = {},
): string {
    const input = sdkInt > 0 && sdkInt < SDK_QUOTED_ARGUMENTS ? INPUT_WITHOUT_SCRIPT : 'input';
    // From Android 10, where scrcpy starts to take input for other displays too.
    const display = displayId > 0 ? ` -d ${displayId}` : '';
    return withDeadKeys(text)
        .split(/(?<=%)(?=s)/)
        .map((part) => `${input}${display} text ${shArg(part)}`)
        .join(' && ');
}

/** The same for the standard input of a device shell. In braces, so that a script cut short runs not at all. */
function inputTextScript(command: string): string {
    return `{ ${command}\n} </dev/null\n`;
}

/** What to say about a command that failed, or undefined if it did not. In fixed words: `output` may hold the text. */
function failure(code: number | null, output: string): string | undefined {
    if (code === null) return 'the device did not take it (adb was cut off)';
    if (code !== 0) return `the device did not take it (exit code ${code})`;
    // Before Android 7 adb passes no exit code on, and `input` itself never tells of wrong arguments with one.
    const isError = /error|exception|killed|not found/i.test(output);
    return isError ? 'the device did not take it (it reported an error)' : undefined;
}

interface Job {
    owner: DeviceTyper;
    /** Does the work; calls `free` once the next one may start. */
    start: (free: () => void) => void;
    /** Ends it, before or after its start; if it had started, `free` is still called. Not there on what is never cancelled. */
    cancel?: () => void;
}

/**
 * What is typed on each device, and what waits for it, first come first served.
 * Two viewers can type on one device; their pieces take turns, so that neither
 * cuts into a dead key and its letter, or waits in Android's queue behind the
 * other.
 */
const lines = new Map<string, { running: Job; waiting: Job[] }>();

function join(serial: string, job: Job): void {
    const line = lines.get(serial);
    if (line) line.waiting.push(job);
    else run(serial, { running: job, waiting: [] });
}

function run(serial: string, line: { running: Job; waiting: Job[] }): void {
    lines.set(serial, line);
    let isFree = false;
    line.running.start(() => {
        if (isFree) return;
        isFree = true;
        const next = line.waiting.shift();
        if (next) run(serial, { running: next, waiting: line.waiting });
        else lines.delete(serial);
    });
}

export interface TypeOptions {
    displayId?: number | undefined;
    sdkInt: number;
}

export class DeviceTyper {
    private isStopped = false;

    /** `spawnShell` starts `adb shell` with a command on the device, with a pipe for its standard input if asked. */
    constructor(
        private readonly serial: string,
        private readonly spawnShell: (command: string, stdin: 'ignore' | 'pipe') => ChildProcess,
        private readonly now: () => number = () => performance.now(),
    ) {}

    /**
     * Type `text`. Resolves with the milliseconds it took once the device is
     * through with it, without the wait for other pieces; rejects with a reason
     * for the user, which never has the text in it.
     */
    public type(text: unknown, { displayId, sdkInt }: TypeOptions): Promise<number> {
        return new Promise((resolve, reject) => {
            if (this.isStopped) throw new Error('the stream has ended');
            if (typeof text !== 'string' || !text || text.length > MAX_PIECE_LENGTH || text.includes('\0')) {
                throw new Error('not a piece of text');
            }
            // Either way of handing it over is wrong on some version: see SDK_STANDARD_INPUT.
            if (!(sdkInt > 0)) throw new Error('the android version of the device is not known');
            const command = inputTextCommand(text, { displayId, sdkInt });
            let child: ChildProcess | undefined;
            let isOver = false;
            let hold = (): void => {};
            join(this.serial, {
                owner: this,
                start: (free) => {
                    if (isOver) return free();
                    const startedAt = this.now();
                    hold = () => {
                        setTimeout(free, Math.max(0, startedAt + HOLD_MS - this.now())).unref();
                    };
                    const settle = (reason?: string): void => {
                        if (isOver) return;
                        isOver = true;
                        if (reason) {
                            reject(new Error(reason));
                            hold();
                        } else {
                            resolve(this.now() - startedAt);
                            free();
                        }
                    };
                    try {
                        child = this.spawn(command, sdkInt, settle);
                    } catch {
                        // Nothing has reached the device.
                        hold = free;
                        settle('the device did not take it (adb could not be started)');
                    }
                },
                cancel: () => {
                    if (isOver) return;
                    isOver = true;
                    reject(new Error('stopped'));
                    // It may not end, or never say so; the line is freed by the clock either way.
                    child?.kill('SIGKILL');
                    hold();
                },
            });
        });
    }

    /**
     * Run `write` once nothing is being typed on the device: at once, if that is
     * now. A cancel leaves it in line; the end of the stream does not.
     */
    public whenIdle(write: () => void): void {
        join(this.serial, {
            owner: this,
            start: (free) => {
                if (!this.isStopped) write();
                free();
            },
        });
    }

    /** Whether a piece is being typed on the device, by any viewer, or may still be after it was cut off. */
    public isBusy(): boolean {
        return lines.has(this.serial);
    }

    /** End the piece that is being typed for this viewer, and drop those that wait. Their promises reject at once. */
    public cancel(): void {
        const line = lines.get(this.serial);
        if (!line) return;
        const dropped = line.waiting.filter((job) => job.owner === this && job.cancel);
        line.waiting.splice(0, line.waiting.length, ...line.waiting.filter((job) => !dropped.includes(job)));
        for (const job of dropped) job.cancel?.();
        if (line.running.owner === this) line.running.cancel?.();
    }

    /** The stream has ended: cancel, and take nothing more. */
    public stop(): void {
        this.isStopped = true;
        this.cancel();
    }

    /**
     * There is no time limit: the command ends by itself when the app has
     * handled the keys, adb ends it when the device goes away, and the user can
     * cancel it at any time.
     */
    private spawn(command: string, sdkInt: number, settle: (reason?: string) => void): ChildProcess {
        const usesInput = sdkInt >= SDK_STANDARD_INPUT;
        const child = usesInput ? this.spawnShell('exec sh', 'pipe') : this.spawnShell(command, 'ignore');
        let output = '';
        let isInputLost = false;
        for (const stream of [child.stdout, child.stderr]) {
            stream?.on('data', (data: Buffer) => {
                if (output.length < MAX_OUTPUT_LENGTH) output += data.toString();
            });
        }
        child.on('error', () => settle('the device did not take it (adb could not be started)'));
        child.on('close', (code) => {
            settle(failure(code, output) ?? (isInputLost ? 'the device did not take it (adb was cut off)' : undefined));
        });
        if (usesInput) {
            // Without a listener this would end the server: adb may be gone before it has read everything.
            child.stdin?.on('error', () => {
                isInputLost = true;
            });
            child.stdin?.end(inputTextScript(command));
        }
        return child;
    }
}
