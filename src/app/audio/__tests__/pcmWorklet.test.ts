import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { PCM_WORKLET_NAME, PCM_WORKLET_SOURCE } from '../PcmWorklet';

/**
 * The real worklet source, fed the way a connection feeds it and read the way
 * the sound card does: 128 samples at a time.
 *
 * Every sample carries its own number, so what comes out shows exactly how late
 * the sound is, what was skipped and where it fell silent. No clock is involved:
 * time is the number of samples played.
 */

interface Processor {
    port: { onmessage(e: { data: { channels: Float32Array[]; numFrames: number } }): void };
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

function createProcessor(sampleRate: number): Processor {
    let Registered: (new () => Processor) | undefined;
    vm.runInNewContext(PCM_WORKLET_SOURCE, {
        sampleRate,
        AudioWorkletProcessor: class {
            public port = {};
        },
        registerProcessor: (name: string, processor: new () => Processor) => {
            expect(name).toBe(PCM_WORKLET_NAME);
            Registered = processor;
        },
    });
    return new Registered!();
}

/** When the sound recorded at second `t` reaches the browser. Order is kept, as on a WebSocket. */
type Arrival = (t: number) => number;

const steady: Arrival = (t) => t;
/** Nothing from `from` for `length` seconds, then all of it, at `speed` times real time. */
const stall =
    (from: number, length: number, speed = Number.POSITIVE_INFINITY): Arrival =>
    (t) =>
        t < from ? t : Math.max(t, from + length + (t - from) / speed);
/** The same stall again and again. */
const stallEvery =
    (period: number, length: number): Arrival =>
    (t) => {
        const from = Math.floor(t / period) * period;
        return from > 0 && t < from + length ? from + length : t;
    };
/** Up to `most` seconds late, differently for every block, but the same in every run. */
const jitter = (most: number): Arrival => {
    let seed = 7;
    return (t) => {
        seed = (seed * 16807) % 2147483647;
        return t + (seed / 2147483647) * most;
    };
};

interface Heard {
    /** How late the sound is at the end, in seconds. */
    delay: number;
    /** The last moment it was more than half a second late. */
    lateUntil: number;
    /** Places where samples were left out, and how many seconds in all. */
    skips: number;
    skipped: number;
    /** Times the sound fell silent after it had begun. */
    gaps: number;
}

function play(arrival: Arrival, { seconds = 60, block = 960, resumedAt = 0, sampleRate = 48000 } = {}): Heard {
    const processor = createProcessor(sampleRate);
    const total = seconds * sampleRate;
    const arrivals: { at: number; first: number }[] = [];
    for (let first = 0; first + block <= total; first += block) {
        const at = arrival((first + block) / sampleRate);
        arrivals.push({ at: Math.max(at, arrivals.at(-1)?.at ?? 0), first });
    }

    const heard: Heard = { delay: 0, lateUntil: 0, skips: 0, skipped: 0, gaps: 0 };
    let next = 0;
    let last = 0;
    let silent = true;
    for (let now = 0; now < total; now += 128) {
        for (; next < arrivals.length && arrivals[next]!.at <= now / sampleRate; next++) {
            const first = arrivals[next]!.first;
            // Numbered from 1: silence is 0.
            const samples = Float32Array.from({ length: block }, (_, i) => first + i + 1);
            processor.port.onmessage({ data: { channels: [samples, samples], numFrames: block } });
        }
        // A suspended AudioContext does not call process().
        if (now / sampleRate < resumedAt) continue;
        const output = [new Float32Array(128), new Float32Array(128)];
        processor.process([], [output]);
        output[0]!.forEach((sample, i) => {
            if (sample === 0) {
                if (!silent) heard.gaps += 1;
                silent = true;
                return;
            }
            if (last > 0 && sample !== last + 1) {
                heard.skips += 1;
                heard.skipped += (sample - last - 1) / sampleRate;
            }
            last = sample;
            silent = false;
            heard.delay = (now + i + 1 - sample) / sampleRate;
        });
        if (heard.delay > 0.5) heard.lateUntil = now / sampleRate;
    }
    return heard;
}

/** Up to one second for the burst to end in, ten to be sure, and the second being counted. */
const CAUGHT_UP_AFTER = 12;

describe('PcmWorklet after one stall', () => {
    it.each([
        ['all at once', stall(5, 2), 48000],
        ['at 20 times the speed', stall(5, 2, 20), 48000],
        ['at 4 times the speed, starting between two seconds', stall(5.7, 2, 4), 48000],
        ['all at once, on a 44.1 kHz context', stall(5, 2), 44100],
    ])('2 s, with the sound arriving %s: the delay goes away, in one skip', (_name, arrival, sampleRate) => {
        const heard = play(arrival, { sampleRate });

        expect(heard.delay).toBeLessThanOrEqual(0.5);
        // The burst itself took at most 0.67 s.
        expect(heard.lateUntil).toBeLessThanOrEqual(7.7 + 0.7 + CAUGHT_UP_AFTER);
        expect(heard.skips).toBe(1);
        expect(heard.skipped).toBeLessThanOrEqual(2);
        expect(heard.gaps).toBe(1); // the stall itself
    });

    it('10 s, with the sound arriving at twice the speed: it waits for the end of the burst and skips once', () => {
        // Ten seconds of sound and what follows it: caught up with at second 25.
        const heard = play(stall(5, 10, 2), { seconds: 90 });

        expect(heard.delay).toBeLessThanOrEqual(0.5);
        expect(heard.lateUntil).toBeLessThanOrEqual(25 + CAUGHT_UP_AFTER);
        expect(heard.skips).toBe(1);
        expect(heard.gaps).toBe(1);
    });

    it('30 s of waiting for the first click: the old sound is dropped once', () => {
        const heard = play(steady, { resumedAt: 30 });

        expect(heard.delay).toBeLessThanOrEqual(0.5);
        expect(heard.lateUntil).toBeLessThanOrEqual(30 + CAUGHT_UP_AFTER);
        expect(heard.skips).toBe(1);
        expect(heard.gaps).toBe(0);
    });
});

describe('PcmWorklet loses nothing it needs', () => {
    it.each([
        ['a steady stream in 20 ms blocks', steady, 960],
        ['a steady stream in 96 ms blocks', steady, 4608],
        ['blocks up to 0.4 s late', jitter(0.4), 960],
        ['96 ms blocks up to 0.4 s late', jitter(0.4), 4608],
    ])('%s', (_name, arrival, block) => {
        expect(play(arrival, { seconds: 120, block }).skips).toBe(0);
    });

    // The queue left by the first stall bridges the next ones. Dropping it because
    // it is long would make every stall audible.
    it.each([3, 5, 10])('a 0.6 s stall every %i s: silent once, as with no limit at all', (period) => {
        const heard = play(stallEvery(period, 0.6), { seconds: 120 });

        expect(heard.skips).toBe(0);
        expect(heard.gaps).toBe(1);
    });

    it('a long stall before the short ones: only what the short ones never use is dropped', () => {
        const long = stall(5, 3);
        const short = stallEvery(3, 0.6);

        const heard = play((t) => (t < 9 ? long(t) : short(t)), { seconds: 120 });

        expect(heard.skips).toBe(1);
        expect(heard.gaps).toBe(1);
        expect(heard.delay).toBeLessThan(1);
    });

    it('the last block is never dropped, however long it is', () => {
        const heard = play(steady, { seconds: 60, block: 15 * 48000 });

        expect(heard.skips).toBe(0);
        expect(heard.gaps).toBe(0);
    });
});
