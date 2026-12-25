import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyEvents } from '../injectText';
import { isShortText, SHORT_TEXT_KEY_EVENTS, ShortTexts, STALE_AFTER_MS, typeText } from '../textTyping';

/** Android drops a key event whose turn comes this long after it was made (`STALE_EVENT_TIMEOUT`). */
const DROPPED_AFTER_MS = 10_000;

/**
 * A device whose text field handles one key event per `msPerEvent`, on a clock
 * of its own. As `input text` does, a piece makes all its key events at once and
 * hands them over one by one; the answer comes when the last is through. A piece
 * with `%s` in it takes a command more for each, and each of them has to start.
 */
function device(msPerEvent: number, startMs = 100) {
    const field = {
        msPerEvent,
        text: '',
        elapsed: [] as number[],
        pieces: [] as string[],
        send: async (piece: string): Promise<number> => {
            field.pieces.push(piece);
            let took = 0;
            for (const command of piece.split(/(?<=%)(?=s)/)) {
                let age = 0;
                for (const character of command) {
                    // A letter arrives if none of its key events was dropped.
                    const isWhole = age + (keyEvents(character) - 1) * field.msPerEvent < DROPPED_AFTER_MS;
                    age += keyEvents(character) * field.msPerEvent;
                    if (isWhole) field.text += character;
                }
                took += startMs + age;
            }
            field.elapsed.push(took);
            return took;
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

    it('types a row of %s whole where `input` starts slowly, and does not call the field slow', async () => {
        const text = `INSERT INTO people VALUES (${'%s'.repeat(8)}) -- ${'a note '.repeat(20)}`;
        const field = device(1000 / 174, 1500);

        const result = await typeText(text, { send: field.send });

        expect(result).toEqual({ end: 'done', sent: text.length });
        expect(field.text).toBe(text);
        expect(field.pieces.join('')).toBe(text);
    });

    it.each([3000, 4000, 6000])(
        'keeps the size of the first piece where `input` takes %i ms to start',
        async (startMs) => {
            const field = device(1000 / 174, startMs);

            const result = await typeText(LONG, { send: field.send });

            expect(result).toEqual({ end: 'done', sent: LONG.length });
            expect(field.text).toBe(LONG);
            // 50 key events, 25 of these characters; only the last piece may be shorter.
            expect(Math.min(...field.pieces.slice(0, -1).map((piece) => piece.length))).toBeGreaterThanOrEqual(25);
        },
    );

    describe('a field that takes fewer than 5 key events a second', () => {
        it.each([
            ['from the start, 4.8 a second', 208, 208],
            ['from the start, 2 a second', 500, 500],
            ['after a fast beginning', 6, 210],
            ['after a slow beginning', 150, 210],
        ])(
            '%s: ends as slow, never as done, and only the last piece may lack something',
            async (_name, first, then) => {
                const field = device(first);
                const result = await typeText(LONG, {
                    send: async (piece) => {
                        if (field.pieces.length === 3) field.msPerEvent = then;
                        return field.send(piece);
                    },
                });
                const last = field.pieces.at(-1)!;
                const sent = field.pieces.join('');
                expect(result).toEqual({ end: 'slow', sent: sent.length, unsure: last.length });
                expect(sent.length).toBeLessThan(LONG.length);
                expect(field.text.startsWith(sent.slice(0, -last.length)), 'all before it is there').toBe(true);
            },
        );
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

    it('stops at once, although the device never answers, and names the piece on its way', async () => {
        const abort = new AbortController();
        const cancel = vi.fn();
        const sent: string[] = [];
        const run = typeText(LONG, {
            signal: abort.signal,
            cancel,
            send: (piece) => {
                sent.push(piece);
                return sent.length === 1 ? Promise.resolve(1000) : new Promise(() => undefined);
            },
        });
        await turn();
        expect(sent).toHaveLength(2);
        expect(cancel).not.toHaveBeenCalled();

        abort.abort();

        expect(cancel, 'before anything else can close the connection').toHaveBeenCalledTimes(1);
        expect(await run).toEqual({
            end: 'stopped',
            sent: sent[0]!.length,
            unsure: sent[1]!.length,
        });
        expect(sent).toHaveLength(2);
    });

    it('is stopped, not failed, when the cancel rejects the piece on its way, as the connection does', async () => {
        const abort = new AbortController();
        let reject: (reason: Error) => void = () => undefined;
        const run = typeText('hello', {
            signal: abort.signal,
            send: () =>
                new Promise((_resolve, no) => {
                    reject = no;
                }),
            cancel: () => reject(new Error('stopped')),
        });
        abort.abort();
        expect(await run).toEqual({ end: 'stopped', sent: 0, unsure: 5 });
    });

    it.each([
        ['an answer', (resolve: (ms: number) => void) => resolve(1000)],
        ['a rejection', (_resolve: unknown, reject: (reason: Error) => void) => reject(new Error('stopped'))],
    ])('is stopped also when %s was already on its way, and sends no other piece', async (_name, settle) => {
        const abort = new AbortController();
        const sent: string[] = [];
        let act: () => void = () => undefined;
        const run = typeText(LONG, {
            signal: abort.signal,
            send: (piece) => {
                sent.push(piece);
                return new Promise((resolve, reject) => {
                    act = () => settle(resolve, reject);
                });
            },
        });
        act();
        abort.abort();
        expect(await run).toEqual({ end: 'stopped', sent: 0, unsure: sent[0]!.length });
        expect(sent).toHaveLength(1);
    });

    it('sends nothing at all when it was stopped before', async () => {
        const send = vi.fn();
        const cancel = vi.fn();
        const signal = AbortSignal.abort();
        expect(await typeText('hi', { signal, send, cancel })).toEqual({ end: 'stopped', sent: 0, unsure: 0 });
        expect(send).not.toHaveBeenCalled();
        expect(cancel).not.toHaveBeenCalled();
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

describe('a short text', () => {
    it('is one of at most 200 key events, however many characters that is', () => {
        expect(SHORT_TEXT_KEY_EVENTS).toBe(200);
        expect(isShortText('a'.repeat(100))).toBe(true);
        expect(isShortText('a'.repeat(101))).toBe(false);
        // Shift goes down and up for each of these.
        expect(isShortText('A'.repeat(50))).toBe(true);
        expect(isShortText('A'.repeat(51))).toBe(false);
        expect(isShortText('é'.repeat(25))).toBe(true);
        expect(isShortText('é'.repeat(26))).toBe(false);
    });

    describe('sent through scrcpy, which does not wait', () => {
        let clock = 0;
        const pass = async (ms: number) => {
            clock += ms;
            await vi.advanceTimersByTimeAsync(ms);
        };
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        });
        afterEach(() => {
            vi.useRealTimers();
        });

        function texts() {
            const injected: string[] = [];
            const device = { isBusy: async () => false };
            const short = new ShortTexts(
                (text) => injected.push(text),
                () => device.isBusy(),
                () => clock,
            );
            return { injected, short, device };
        }

        it('is refused while a longer text is being typed, and goes through once that is over', async () => {
            const { injected, short, device } = texts();
            device.isBusy = async () => true;
            expect(await short.send('secret', {})).toEqual({
                end: 'refused',
                sent: 0,
                reason: 'a longer text is still being typed on the device. try again in a few seconds.',
            });
            expect(injected).toEqual([]);
            device.isBusy = async () => false;
            expect(await short.send('secret', {})).toEqual({ end: 'done', sent: 6 });
            expect(injected).toEqual(['secret']);
        });

        it('can be stopped while the server has not said, and is not sent when it says so later', async () => {
            const { injected, short, device } = texts();
            let say: (isBusy: boolean) => void = () => undefined;
            device.isBusy = () =>
                new Promise((resolve) => {
                    say = resolve;
                });
            const abort = new AbortController();
            const run = short.send('secret', { signal: abort.signal });
            await pass(0);
            abort.abort();
            expect(await run).toEqual({ end: 'stopped', sent: 0, unsure: 0 });
            say(false);
            await pass(0);
            expect(injected).toEqual([]);
        });

        it.each([
            ['not busy', () => Promise.resolve(false)],
            ['busy', () => Promise.resolve(true)],
            ['a rejection', () => Promise.reject(new Error('stopped'))],
        ])('is stopped, and not sent, also when the answer was already on its way: %s', async (_name, isBusy) => {
            const { injected, short, device } = texts();
            const abort = new AbortController();
            device.isBusy = isBusy;
            const run = short.send('secret', { signal: abort.signal });
            abort.abort();
            expect(await run).toEqual({ end: 'stopped', sent: 0, unsure: 0 });
            expect(injected).toEqual([]);
        });

        it('goes out at once, and so does another right after it', async () => {
            const { injected, short } = texts();
            expect(await short.send('first', {})).toEqual({ end: 'done', sent: 5 });
            expect(await short.send('second', {})).toEqual({ end: 'done', sent: 6 });
            expect(injected).toEqual(['first', 'second']);
        });

        it('is one message, also with %s in it, which only the server has to split', async () => {
            const { injected, short } = texts();
            const text = `100%sure "it's" \\ %s\nsecond line\tafter a tab`;
            expect(await short.send(text, {})).toEqual({ end: 'done', sent: text.length });
            expect(injected).toEqual([text]);
        });

        it('waits when the ones before it may still fill the queue of the device', async () => {
            const { injected, short } = texts();
            const one = 'A'.repeat(40);
            await short.send(one, {});
            await pass(4000);
            let result: unknown;
            void short.send(one, {}).then((value) => {
                result = value;
            });
            await pass(5999);
            expect(injected).toHaveLength(1);
            // Ten seconds after the first, Android has handled it or dropped it.
            await pass(1);
            expect(injected).toEqual([one, one]);
            expect(result).toEqual({ end: 'done', sent: 40 });
        });

        it('can be stopped while it waits, and then nothing of it is on the device', async () => {
            const { injected, short } = texts();
            await short.send('A'.repeat(50), {});
            const abort = new AbortController();
            const waiting = short.send('secret', { signal: abort.signal });
            await pass(100);
            abort.abort();
            expect(await waiting).toEqual({ end: 'stopped', sent: 0, unsure: 0 });
            await pass(20_000);
            expect(injected).toHaveLength(1);
        });

        it('fails with the reason when there is no connection to send it on', async () => {
            const short = new ShortTexts(
                () => {
                    throw new Error('the connection was lost');
                },
                async () => false,
                () => clock,
            );
            expect(await short.send('secret', {})).toEqual({
                end: 'failed',
                sent: 0,
                unsure: 0,
                reason: 'the connection was lost',
            });
            const { injected, short: asking, device } = texts();
            device.isBusy = () => Promise.reject(new Error('the connection was lost'));
            expect(await asking.send('secret', {})).toMatchObject({ end: 'failed', unsure: 0 });
            expect(injected).toEqual([]);
        });
    });
});
