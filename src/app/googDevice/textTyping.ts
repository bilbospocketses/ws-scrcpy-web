import { keyEvents, nextPiece } from './injectText';

/**
 * Typing a text without losing characters.
 *
 * Android gives the focused app one key event at a time and drops every one
 * whose turn comes more than ten seconds after it was made, without telling
 * anyone. So nothing may pile up in the device's queue: the text goes out in
 * pieces, and the next one only when the device is through with the last. The
 * size follows the speed of the field, which only the device knows.
 *
 * A short text cannot pile up, so it goes as one message to scrcpy, which does
 * not wait. Nearly every password is short, and that way it is never part of a
 * command the server runs, or written to the log of an old Android.
 */

/**
 * The most key events a text sent through scrcpy may take: 100 small letters, 50
 * capitals or signs. The one place to change it. About 2.3 seconds in the slowest
 * field measured, and lost only in one that takes less than 20 a second.
 */
export const SHORT_TEXT_KEY_EVENTS = 200;

/**
 * A piece the device was through with in less than this has lost nothing to
 * age: its key events were made after the clock was started. It is Android's own
 * limit (`STALE_EVENT_TIMEOUT` in `InputDispatcher.cpp`, the same from Android 5 to 16).
 */
export const STALE_AFTER_MS = 10_000;

function countKeyEvents(text: string): number {
    let events = 0;
    for (const character of text) events += keyEvents(character);
    return events;
}

/** Whether `text` goes through scrcpy, at once and without an answer. */
export function isShortText(text: string): boolean {
    return countKeyEvents(text) <= SHORT_TEXT_KEY_EVENTS;
}

/** What one piece should take. Far below the limit above, so that a field may get three times slower at once. */
const TARGET_MS = 3000;

/**
 * The first piece, sent before the speed is known, and the smallest one later:
 * whole in a field of 6 key events a second, and a slower one is told of. Most
 * of the time of a small piece may be the start of the command, so a yet smaller
 * one would not be quicker.
 */
const FIRST_KEY_EVENTS = 50;

/** One quick piece says little about the next, so the size grows at most this much at a time. */
const MAX_GROWTH = 4;

export interface TypeTextOptions {
    /** Types a piece on the device; resolves with the milliseconds it took, once the device is through with it. */
    send: (piece: string) => Promise<number>;
    /** Called with the number of characters sent so far, after each piece. */
    onProgress?: ((sent: number) => void) | undefined;
    /** Ends it at once; the piece that is on its way may still arrive, in part or whole. */
    signal?: AbortSignal | undefined;
    /** Called when it is ended that way, to have the server stop too. The device still types the piece it has. */
    cancel?: (() => void) | undefined;
}

/** How it ended, after `sent` characters. */
export type TypeTextResult =
    | { end: 'done'; sent: number }
    /** The user stopped it; `unsure` characters after `sent` were on their way. */
    | { end: 'stopped'; sent: number; unsure: number }
    /** The last piece took so long that some of its `unsure` characters may have been dropped. */
    | { end: 'slow'; sent: number; unsure: number }
    /** The piece after `sent`, of `unsure` characters, was not confirmed; it may have been typed all the same. */
    | { end: 'failed'; sent: number; unsure: number; reason: string }
    /** Nothing of it was sent, and `reason` tells the user what to do instead. */
    | { end: 'refused'; sent: 0; reason: string };

/** Resolves when `signal` aborts, and runs `act` in the same turn. */
function whenAborted(signal: AbortSignal | undefined, act?: () => void): Promise<'aborted'> {
    return new Promise((resolve) => {
        const onAbort = (): void => {
            // First, because `act` may reject the piece on its way, and whichever comes first is how it ended.
            resolve('aborted');
            act?.();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export async function typeText(
    text: string,
    { send, onProgress, signal, cancel }: TypeTextOptions,
): Promise<TypeTextResult> {
    if (signal?.aborted) return { end: 'stopped', sent: 0, unsure: 0 };
    // An answer may never come, so a stop does not wait for one.
    const aborted = whenAborted(signal, cancel);
    let sent = 0;
    let budget = FIRST_KEY_EVENTS;
    while (sent < text.length) {
        const piece = nextPiece(text.slice(sent), { maxKeyEvents: budget, splitsPercentS: true });
        let elapsedMs: number;
        try {
            const answer = await Promise.race([aborted, send(piece)]);
            if (answer === 'aborted' || signal?.aborted) return { end: 'stopped', sent, unsure: piece.length };
            elapsedMs = answer;
        } catch (error) {
            // A stop wins over whatever was on its way when it came.
            if (signal?.aborted) return { end: 'stopped', sent, unsure: piece.length };
            const reason = error instanceof Error ? error.message : String(error);
            return { end: 'failed', sent, unsure: piece.length, reason };
        }
        sent += piece.length;
        if (elapsedMs >= STALE_AFTER_MS) return { end: 'slow', sent, unsure: piece.length };
        onProgress?.(sent);
        const growth = Math.min(MAX_GROWTH, TARGET_MS / Math.max(1, elapsedMs));
        budget = Math.max(FIRST_KEY_EVENTS, countKeyEvents(piece) * growth);
    }
    return { end: 'done', sent };
}

const STILL_TYPING = 'a longer text is still being typed on the device. try again in a few seconds.';

/**
 * Sends short texts through scrcpy, on one stream. Several in a row share the
 * queue of the device, so together they are held to what one may be: the next
 * waits until those before it are ten seconds old, and handled or dropped. While
 * a long text is being typed, or may still be after a stop, a short one would
 * land in the middle of it, so it is refused. Another viewer's can still start
 * right after the question.
 */
export class ShortTexts {
    private recent: Array<{ at: number; events: number }> = [];

    /**
     * `inject` gives scrcpy one message; it throws, with a reason for the user,
     * when it cannot. `isBusy` tells whether a long text is being typed.
     */
    constructor(
        private readonly inject: (text: string) => void,
        private readonly isBusy: () => Promise<boolean>,
        private readonly now: () => number = () => performance.now(),
    ) {}

    public async send(text: string, { signal }: Pick<TypeTextOptions, 'signal'>): Promise<TypeTextResult> {
        const events = countKeyEvents(text);
        for (;;) {
            if (signal?.aborted) return { end: 'stopped', sent: 0, unsure: 0 };
            this.recent = this.recent.filter(({ at }) => this.now() - at < STALE_AFTER_MS);
            const oldest = this.recent[0];
            const waiting = this.recent.reduce((sum, earlier) => sum + earlier.events, 0);
            if (!oldest || waiting + events <= SHORT_TEXT_KEY_EVENTS) break;
            await this.until(oldest.at + STALE_AFTER_MS, signal);
        }
        try {
            const busy = await Promise.race([whenAborted(signal), this.isBusy()]);
            // A stop wins over an answer that was on its way when it came.
            if (busy === 'aborted' || signal?.aborted) return { end: 'stopped', sent: 0, unsure: 0 };
            if (busy) return { end: 'refused', sent: 0, reason: STILL_TYPING };
            // One message, unless the limit above is ever raised: scrcpy cuts off what is over 300 bytes.
            for (let rest = text; rest; ) {
                const piece = nextPiece(rest, { maxKeyEvents: Number.POSITIVE_INFINITY, splitsPercentS: false });
                this.inject(piece);
                rest = rest.slice(piece.length);
            }
        } catch (error) {
            if (signal?.aborted) return { end: 'stopped', sent: 0, unsure: 0 };
            return { end: 'failed', sent: 0, unsure: 0, reason: (error as Error).message };
        }
        this.recent.push({ at: this.now(), events });
        return { end: 'done', sent: text.length };
    }

    private async until(time: number, signal: AbortSignal | undefined): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const isTime = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, time - this.now());
        });
        await Promise.race([isTime, whenAborted(signal)]);
        clearTimeout(timer);
    }
}
