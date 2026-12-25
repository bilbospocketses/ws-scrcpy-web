import type { ChildProcess } from 'child_process';
import { shArg } from '../security/deviceInput';

/**
 * Types text on a device with Android's own `input text`, one piece at a time.
 *
 * Why not scrcpy's inject-text message: scrcpy hands Android the key events
 * without waiting, so a long text piles up in the queue of Android's input
 * dispatcher, which drops, without a word to anyone, each key event that is ten
 * seconds old when its turn comes. `input text` waits for the app to handle each
 * event before it hands over the next, on every version of Android, and ends
 * when the last one is handled. So the end of the command says that the device
 * is through with the piece, the user's own taps and keys never wait behind more
 * than one key, and no clipboard is involved.
 *
 * All key events of one `input text` are made when it starts, so the ten seconds
 * count for the piece as a whole. The browser keeps the pieces small enough, and
 * judges by the time each one took (`src/app/googDevice/textTyping.ts`).
 */

/** The longest piece taken, in UTF-16 units. The browser's are at most 300 bytes. */
export const MAX_PIECE_LENGTH = 1000;

/** How much of what a failing command says is kept. */
const MAX_OUTPUT_LENGTH = 4096;
const MAX_REASON_LENGTH = 200;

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

/** What to say about a command that failed, or undefined if it did not. */
function failure(code: number | null, output: string): string | undefined {
    // Before Android 7 adb passes no exit code on, and `input` itself never tells of wrong arguments with one.
    const line = output.split('\n').find((candidate) => /error|exception|killed|not found/i.test(candidate));
    if (code === 0 && !line) return undefined;
    const detail = line?.trim().slice(0, MAX_REASON_LENGTH) || (code === null ? 'it was cut off' : `exit code ${code}`);
    return `the device did not take it (${detail})`;
}

/**
 * The last piece in line for each device. Two viewers can type on one device;
 * their pieces take turns, so that neither cuts into a dead key and its letter,
 * or waits in Android's queue behind the other.
 */
const lines = new Map<string, Promise<unknown>>();

export class DeviceTyper {
    private child?: ChildProcess | undefined;
    private isStopped = false;

    /** `spawnShell` starts `adb shell` with a command on the device. */
    constructor(
        private readonly serial: string,
        private readonly spawnShell: (command: string) => ChildProcess,
        private readonly now: () => number = () => performance.now(),
    ) {}

    /**
     * Type `text`. Resolves with the milliseconds it took once the device is
     * through with it, without the wait for other pieces; rejects with a reason
     * for the user, which never has the text in it.
     */
    public async type(
        text: unknown,
        options?: { displayId?: number | undefined; sdkInt?: number | undefined },
    ): Promise<number> {
        if (typeof text !== 'string' || !text || text.length > MAX_PIECE_LENGTH || text.includes('\0')) {
            throw new Error('not a piece of text');
        }
        const command = inputTextCommand(text, options);
        const before = lines.get(this.serial) ?? Promise.resolve();
        const own = before.then(() => this.run(command));
        const settled = own.then(
            () => undefined,
            () => undefined,
        );
        lines.set(this.serial, settled);
        void settled.then(() => {
            if (lines.get(this.serial) === settled) lines.delete(this.serial);
        });
        return own;
    }

    /** The stream has ended: cut off the running piece and start no other. What the device has begun it may finish. */
    public stop(): void {
        this.isStopped = true;
        this.child?.kill();
    }

    /**
     * There is no time limit: the command ends by itself when the app has
     * handled the keys, adb ends it when the device goes away, and the user can
     * close the dialog or the stream at any time.
     */
    private run(command: string): Promise<number> {
        return new Promise((resolve, reject) => {
            if (this.isStopped) throw new Error('the stream has ended');
            const startedAt = this.now();
            let output = '';
            const fail = (error: Error): void => reject(new Error(`the device did not take it (${error.message})`));
            let child: ChildProcess;
            try {
                child = this.spawnShell(command);
            } catch (error) {
                fail(error as Error);
                return;
            }
            this.child = child;
            for (const stream of [child.stdout, child.stderr]) {
                stream?.on('data', (data: Buffer) => {
                    if (output.length < MAX_OUTPUT_LENGTH) output += data.toString();
                });
            }
            child.on('error', fail);
            child.on('close', (code) => {
                this.child = undefined;
                const reason = failure(code, output);
                if (reason) reject(new Error(reason));
                else resolve(this.now() - startedAt);
            });
        });
    }
}
