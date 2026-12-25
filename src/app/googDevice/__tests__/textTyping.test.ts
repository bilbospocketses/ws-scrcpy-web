import { describe, expect, it, vi } from 'vitest';
import { keyEvents } from '../injectText';
import { STALE_AFTER_MS, typeText } from '../textTyping';

/** Android drops a key event whose turn comes this long after it was made (`STALE_EVENT_TIMEOUT`). */
const DROPPED_AFTER_MS = 10_000;

/**
 * A device whose text field handles one key event per `msPerEvent`, on a clock
 * of its own. As `input text` does, a piece makes all its key events at once and
 * hands them over one by one; the answer comes when the last is through.
 */
function device(msPerEvent: number, startMs = 100) {
    const field = {
        text: '',
        elapsed: [] as number[],
        pieces: [] as string[],
        send: async (piece: string): Promise<number> => {
            field.pieces.push(piece);
            let age = 0;
            for (const character of piece) {
                // A letter arrives if none of its key events was dropped.
                const isWhole = age + (keyEvents(character) - 1) * msPerEvent < DROPPED_AFTER_MS;
                age += keyEvents(character) * msPerEvent;
                if (isWhole) field.text += character;
            }
            field.elapsed.push(startMs + age);
            return startMs + age;
        },
    };
    return field;
}

/** Lets everything that is ready to run do so. */
const turn = () => new Promise((resolve) => setImmediate(resolve));

const LONG = Array.from({ length: 400 }, (_, i) => `${String(i).padStart(4, '0')} `).join('');

describe('typeText', () => {
    it('counts as too slow what Android would drop', () => {
        expect(STALE_AFTER_MS).toBeLessThanOrEqual(DROPPED_AFTER_MS);
    });

    describe.each([
        ['a web page, 87 characters per second', 1000 / 174, 100],
        ['a native form, 44 characters per second', 1000 / 88, 100],
        ['an old device, 10 characters per second and 1.5 s to start', 50, 1500],
        ['a crawling one, 6 characters per second', 80, 700],
    ])('into %s', (_name, msPerEvent, startMs) => {
        it.each([
            ['2,000 characters', LONG],
            ['300 accented letters', 'éÀñÜôç'.repeat(50)],
        ])('delivers %s whole', async (_what, text) => {
            const field = device(msPerEvent, startMs);

            const result = await typeText(text, { send: field.send });

            expect(field.text).toBe(text);
            expect(result).toEqual({ end: 'done', sent: text.length });
            expect(Math.max(...field.elapsed), 'far from the ten seconds').toBeLessThan(DROPPED_AFTER_MS / 2);
        });
    });

    it('would lose characters if it were sent at once (control)', async () => {
        const field = device(1000 / 88);
        await field.send(LONG);
        expect(field.text.length).toBeLessThan(LONG.length);
    });

    it('makes the pieces bigger on a fast field and smaller when it slows down', async () => {
        let msPerEvent = 5;
        const sizes: number[] = [];
        await typeText('a'.repeat(1500), {
            send: async (piece) => {
                sizes.push(piece.length);
                if (sizes.length === 4) msPerEvent = 15;
                return piece.length * 2 * msPerEvent;
            },
        });
        expect(sizes[1]).toBeGreaterThan(sizes[0]!);
        expect(sizes[3]).toBeGreaterThan(sizes[1]!);
        expect(sizes[4]).toBeLessThan(sizes[3]!);
    });

    it('stops, and says so, when even the first small piece is too much', async () => {
        const field = device(600);
        const result = await typeText(LONG, { send: field.send });
        expect(field.pieces).toHaveLength(1);
        expect(field.text.length, 'control: this field did lose some').toBeLessThan(field.pieces[0]!.length);
        expect(result).toEqual({
            end: 'slow',
            sent: field.pieces[0]!.length,
            unsure: field.pieces[0]!.length,
        });
    });

    it('stops, and says so, when the field freezes in the middle', async () => {
        const answers = [1000, 1000, STALE_AFTER_MS];
        const sent: string[] = [];
        const result = await typeText(LONG, {
            send: async (piece) => {
                sent.push(piece);
                return answers.shift()!;
            },
        });
        expect(sent).toHaveLength(3);
        expect(result).toEqual({
            end: 'slow',
            sent: sent.join('').length,
            unsure: sent[2]!.length,
        });
    });

    it('keeps the rest back until the device is through with a piece', async () => {
        const answers: Array<(ms: number) => void> = [];
        const sent: string[] = [];
        const progress = vi.fn();
        const run = typeText('a'.repeat(100), {
            send: (piece) => {
                sent.push(piece);
                return new Promise((resolve) => answers.push(resolve));
            },
            onProgress: progress,
        });
        await turn();
        expect(sent).toHaveLength(1);
        expect(progress).not.toHaveBeenCalled();

        answers[0]!(3000);
        await turn();
        expect(sent).toHaveLength(2);
        expect(progress.mock.calls).toEqual([[sent[0]!.length]]);

        for (let i = 1; sent.join('').length < 100 || answers.length > i; i++) {
            answers[i]!(3000);
            await turn();
        }
        expect(await run).toEqual({ end: 'done', sent: 100 });
        expect(sent.join('')).toBe('a'.repeat(100));
    });

    it('sends nothing more after a stop, and counts the piece that was on its way', async () => {
        const abort = new AbortController();
        const sent: string[] = [];
        const result = await typeText(LONG, {
            signal: abort.signal,
            send: async (piece) => {
                sent.push(piece);
                if (sent.length === 2) abort.abort();
                return 1000;
            },
        });
        expect(sent).toHaveLength(2);
        expect(result).toEqual({ end: 'stopped', sent: sent.join('').length });
    });

    it('is done, not stopped, when the stop comes during the last piece', async () => {
        const abort = new AbortController();
        const send = async () => {
            abort.abort();
            return 10;
        };
        expect(await typeText('hi', { signal: abort.signal, send })).toEqual({
            end: 'done',
            sent: 2,
        });
    });

    it('does not count a piece whose answer never came, and names it', async () => {
        const sent: string[] = [];
        const result = await typeText(LONG, {
            send: async (piece) => {
                sent.push(piece);
                if (sent.length === 2) throw new Error('the connection was lost');
                return 1000;
            },
        });
        expect(result).toEqual({
            end: 'failed',
            sent: sent[0]!.length,
            unsure: sent[1]!.length,
            reason: 'the connection was lost',
        });
    });
});
