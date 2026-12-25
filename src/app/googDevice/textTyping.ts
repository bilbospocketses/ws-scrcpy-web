import { keyEvents, nextPiece } from './injectText';

/**
 * Typing a long text without losing characters.
 *
 * Android gives the focused app one key event at a time and drops every one
 * whose turn comes more than ten seconds after it was made, without telling
 * anyone. So nothing may pile up in the device's queue: the text goes out in
 * pieces, and the next one only when the device is through with the last. The
 * size follows the speed of the field, which only the device knows.
 */

/**
 * A piece the device was through with in less than this has lost nothing to
 * age: its key events were made after the clock was started. It is Android's own
 * limit (`STALE_EVENT_TIMEOUT` in `InputDispatcher.cpp`, the same from Android 5 to 16).
 */
export const STALE_AFTER_MS = 10_000;

/** What one piece should take. Far below the limit above, so that a field may get three times slower at once. */
const TARGET_MS = 3000;

/** The first piece, sent before the speed is known: safe in a field of 3 characters per second. */
const FIRST_KEY_EVENTS = 50;

/** One quick piece says little about the next, so the size grows at most this much at a time. */
const MAX_GROWTH = 4;

export interface TypeTextOptions {
    /** Types a piece on the device; resolves with the milliseconds it took, once the device is through with it. */
    send: (piece: string) => Promise<number>;
    /** Called with the number of characters sent so far, after each piece. */
    onProgress?: ((sent: number) => void) | undefined;
    /** Ends it after the piece that is on its way. */
    signal?: AbortSignal | undefined;
}

/** How it ended, after `sent` characters. */
export type TypeTextResult =
    | { end: 'done' | 'stopped'; sent: number }
    /** The last piece took so long that some of its `unsure` characters may have been dropped. */
    | { end: 'slow'; sent: number; unsure: number }
    /** The piece after `sent`, of `unsure` characters, was not confirmed; it may have been typed all the same. */
    | { end: 'failed'; sent: number; unsure: number; reason: string };

export async function typeText(text: string, { send, onProgress, signal }: TypeTextOptions): Promise<TypeTextResult> {
    let sent = 0;
    let budget = FIRST_KEY_EVENTS;
    while (sent < text.length) {
        if (signal?.aborted) return { end: 'stopped', sent };
        const piece = nextPiece(text.slice(sent), budget);
        let elapsedMs: number;
        try {
            elapsedMs = await send(piece);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return { end: 'failed', sent, unsure: piece.length, reason };
        }
        sent += piece.length;
        if (elapsedMs >= STALE_AFTER_MS) return { end: 'slow', sent, unsure: piece.length };
        onProgress?.(sent);
        const events = [...piece].reduce((sum, character) => sum + keyEvents(character), 0);
        budget = events * Math.min(MAX_GROWTH, TARGET_MS / Math.max(1, elapsedMs));
    }
    return { end: 'done', sent };
}
