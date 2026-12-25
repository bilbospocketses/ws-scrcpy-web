// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioPlayer } from '../AudioPlayer';
import { createPcmProcessor, type PcmProcessor } from './createPcmProcessor';
import { documentListeners, own, stopOwnedPlayers } from './ownedPlayers';

/**
 * A browser suspends an AudioContext: before the first click in the page, and
 * again whenever it wants to, a background tab for example. Nothing is played
 * then, but the sound keeps coming. It all used to be queued, so memory grew
 * for as long as that lasted, and the sound came back that much too late.
 *
 * The real player drives the real worklet source here. A block is 20 ms and
 * every sample in it carries the block's number, so what is heard says which
 * blocks were played. Time is the number of samples asked for, not a clock.
 */

const BLOCK = 960;
const PER_SECOND = 50;
/** 0.2 s: what is kept while the context is suspended. */
const KEPT = 10;

let context: FakeAudioContext;
let processor: PcmProcessor;

class FakeAudioContext {
    public state: 'suspended' | 'running' | 'closed' = 'suspended';
    public onstatechange: (() => void) | null = null;
    public destination = {};
    public audioWorklet = { addModule: () => Promise.resolve() };
    constructor() {
        context = this;
    }
    createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
    resume(): Promise<void> {
        this.become('running');
        return Promise.resolve();
    }
    close(): Promise<void> {
        this.become('closed');
        return Promise.resolve();
    }
    become(state: 'suspended' | 'running' | 'closed'): void {
        this.state = state;
        this.onstatechange?.();
    }
}

class FakeAudioWorkletNode {
    public port = { postMessage: (data: unknown) => this.processor.port.onmessage({ data }) };
    private readonly processor = createPcmProcessor(48000);
    constructor() {
        processor = this.processor;
    }
    connect(): void {}
    disconnect(): void {}
}

/** Decodes at once: the packet's block number becomes the value of every sample. */
class FakeAudioDecoder {
    public state = 'unconfigured';
    constructor(private readonly init: { output(data: unknown): void }) {}
    configure(): void {
        this.state = 'configured';
    }
    decode(chunk: { data: Uint8Array }): void {
        const number = new DataView(chunk.data.buffer).getInt16(0, true);
        this.init.output({
            numberOfChannels: 2,
            numberOfFrames: chunk.data.byteLength / 4,
            copyTo: (target: Float32Array) => target.fill(number / 32768),
            close() {},
        });
    }
    close(): void {
        this.state = 'closed';
    }
}

beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
    vi.stubGlobal('AudioDecoder', FakeAudioDecoder);
    vi.stubGlobal(
        'EncodedAudioChunk',
        class {
            public readonly data: Uint8Array;
            constructor(init: { data: Uint8Array }) {
                this.data = init.data;
            }
        },
    );
    class FakeURL extends URL {
        static override createObjectURL = vi.fn(() => 'blob:fake');
        static override revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', FakeURL);
});

afterEach(() => {
    stopOwnedPlayers();
    vi.unstubAllGlobals();
});

describe.each(['raw', 'opus'])('AudioPlayer while the AudioContext is suspended (%s)', (codec) => {
    let player: AudioPlayer;
    let sent: number;

    beforeEach(async () => {
        sent = 0;
        player = own(new AudioPlayer(codec));
        await player.start();
    });

    /** The next `seconds` of sound arrive, all at once. */
    function arrive(seconds: number): void {
        for (let i = 0; i < Math.round(seconds * PER_SECOND); i++) arriveBlock(BLOCK);
    }

    /** One block of any length. */
    function arriveBlock(frames: number): void {
        sent += 1;
        const samples = new Int16Array(frames * 2).fill(sent);
        player.pushFrame(new Uint8Array(samples.buffer), 0n, false);
    }

    /** Play for `seconds` and return the numbers of the blocks heard, in order. Silence is left out. */
    function hear(seconds: number): number[] {
        const heard: number[] = [];
        for (let frames = 0; frames < seconds * 48000; frames += 128) {
            const output = [new Float32Array(128), new Float32Array(128)];
            processor.process([], [output]);
            for (const sample of output[0]!) {
                const number = Math.round(sample * 32768);
                if (number > 0 && number !== heard.at(-1)) heard.push(number);
            }
        }
        return heard;
    }

    /** Sound arrives and is played in step. */
    function live(seconds: number): number[] {
        const heard: number[] = [];
        for (let i = 0; i < seconds * PER_SECOND; i++) {
            arrive(1 / PER_SECOND);
            heard.push(...hear(1 / PER_SECOND));
        }
        return heard;
    }

    const blocks = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

    it('a context that never started keeps only the newest 0.2 s, and the first click plays that', async () => {
        arrive(120);
        await player.resume();

        expect(hear(130)).toEqual(blocks(sent - KEPT + 1, sent));
    });

    it('the sound after the first click is on time at once and nothing is skipped later', async () => {
        arrive(60);
        await player.resume();
        const first = sent - KEPT + 1;

        const heard = [...new Set(live(20))];

        expect(heard[0]).toBe(first);
        expect(heard).toEqual(blocks(first, heard.at(-1)!));
        // Never more than what was kept, plus the block being played.
        expect(sent - heard.at(-1)!).toBeLessThanOrEqual(KEPT + 1);
    });

    it('a context suspended again after it had played does the same, whatever was still queued', async () => {
        await player.resume();
        live(5);
        arrive(2); // a burst, not played yet when the browser suspends the context
        context.become('suspended');
        arrive(60);
        context.become('running');

        expect(hear(70)).toEqual(blocks(sent - KEPT + 1, sent));
    });

    it('the queue from before a suspension is old sound too, even if nothing arrives meanwhile', async () => {
        await player.resume();
        arrive(2);
        context.become('suspended');
        context.become('running');

        expect(hear(5)).toEqual(blocks(sent - KEPT + 1, sent));
    });

    it('works every time it is suspended', async () => {
        for (let i = 0; i < 3; i++) {
            context.become('running');
            live(1);
            context.become('suspended');
            arrive(30);
        }
        context.become('running');

        expect(hear(40)).toEqual(blocks(sent - KEPT + 1, sent));
    });

    it('keeps the order when sound arrives before the browser reports that the context runs', () => {
        arrive(1);
        context.state = 'running'; // the event is still on its way
        arrive(0.1);
        context.onstatechange?.();
        arrive(0.1);

        const heard = hear(2);
        expect(heard).toEqual(blocks(heard[0]!, sent));
        expect(heard[0]).toBeGreaterThanOrEqual(sent - 2 * KEPT);
    });

    // Seen in Chrome: a context that may play at once still reads 'suspended' for
    // a moment after it runs. Sound held back in that moment stayed late for good.
    it('a context that runs before it says so is not made late', () => {
        const before = live(0.1);
        context.become('running');
        const after = live(1);

        const heard = [...new Set([...before, ...after])];
        expect(heard).toEqual(blocks(1, heard.at(-1)!));
        // A block is not a whole number of quanta, so one can still be playing.
        expect(sent - heard.at(-1)!).toBeLessThanOrEqual(1);
        expect(before.length).toBeGreaterThan(0);
    });

    it('drops nothing while the context runs, however long the burst', async () => {
        await player.resume();
        hear(1);
        arrive(5);

        expect(hear(6)).toEqual(blocks(1, sent));
    });

    it('keeps the order when a block is too large to go out and the next one is small enough', async () => {
        arrive(0.1);
        arriveBlock(5000); // with the 0.1 s before it, over 0.2 s
        arriveBlock(960);
        await player.resume();

        // 10,760 frames in all: the two oldest go, whole, to come down to 0.2 s.
        expect(hear(1)).toEqual(blocks(3, sent));
    });

    it.each([0, 0.1])('a block over 0.2 s is dropped once smaller ones follow, after %s s of sound', async (first) => {
        arrive(first);
        arriveBlock(12_000);
        const large = sent;
        arrive(0.06);
        await player.resume();

        expect(hear(1)).toEqual(blocks(large + 1, sent));
    });

    it('a block over 0.2 s is played if it is the newest', async () => {
        arrive(1);
        arriveBlock(12_000);
        await player.resume();

        expect(hear(1)).toEqual([sent]);
    });

    it('a restart does not play what was kept before it', async () => {
        arrive(1);
        player.stop();
        await player.start();
        const before = sent;
        // Still suspended, so this is flushed together with anything left over.
        arrive(0.1);
        await player.resume();

        expect(hear(1)).toEqual(blocks(before + 1, sent));
    });
});

// Last on purpose: it starts by looking at what the rows above have left behind.
it('no row leaves a listener on the document', async () => {
    expect(documentListeners()).toEqual([]);

    const player = own(new AudioPlayer('raw'));
    await player.start();
    expect(documentListeners()).toHaveLength(4);
    player.stop();
    expect(documentListeners()).toEqual([]);
});
