// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioPlayer, MAX_DECODER_ERRORS_IN_A_ROW } from '../AudioPlayer';
import { documentListeners, own, stopOwnedPlayers } from './ownedPlayers';

/**
 * One rejected packet must not end the sound.
 *
 * WebCodecs closes an `AudioDecoder` when it reports an error, and a closed
 * decoder never decodes again. The player only logged the error, so a single
 * empty or invalid packet left the session silent until the stream was reopened.
 *
 * The fake below keeps the parts of the real contract that made this a bug:
 * errors arrive asynchronously, the decoder is already closed when they do, and
 * a closed decoder throws on `configure()`, `decode()` and `close()`.
 */

/** First byte of a packet, or of a config packet, that the fake reacts to. */
const REJECTED = 0xff;
const THROWS = 0xfe;

type DecoderInit = { output: (data: unknown) => void; error: (err: DOMException) => void };

class FakeAudioDecoder {
    public static created: FakeAudioDecoder[] = [];
    /** How many of the next configure() calls throw. */
    public static configureThrows = 0;

    public state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured';
    public configs: { codec: string; description?: Uint8Array }[] = [];
    public decodeCalls: Uint8Array[] = [];

    constructor(public readonly init: DecoderInit) {
        FakeAudioDecoder.created.push(this);
    }

    configure(config: { codec: string; description?: Uint8Array }): void {
        this.assertOpen('configure');
        if (FakeAudioDecoder.configureThrows > 0) {
            FakeAudioDecoder.configureThrows -= 1;
            throw new TypeError('bad config');
        }
        this.configs.push(config);
        this.state = 'configured';
        // Chrome plays AAC configured with an empty description and rejects FLAC.
        const emptyFlac = config.codec === 'flac' && config.description?.length === 0;
        if (emptyFlac || config.description?.[0] === REJECTED) this.failLater('Unsupported configuration');
    }

    decode(chunk: { data: Uint8Array }): void {
        this.assertOpen('decode');
        if (this.state !== 'configured') throw new DOMException('not configured', 'InvalidStateError');
        this.decodeCalls.push(chunk.data);
        if (chunk.data[0] === THROWS) throw new TypeError('bad chunk');
        if (chunk.data.length === 0 || chunk.data[0] === REJECTED) {
            this.failLater('Decoding error');
            return;
        }
        queueMicrotask(() => {
            if (this.state === 'closed') return;
            decoded.push(chunk.data[0]!);
            this.init.output({ numberOfChannels: 2, numberOfFrames: 960, copyTo() {}, close() {} });
        });
    }

    close(): void {
        this.assertOpen('close');
        this.state = 'closed';
    }

    private failLater(message: string): void {
        queueMicrotask(() => {
            if (this.state === 'closed') return;
            this.state = 'closed';
            this.init.error(new DOMException(message, 'EncodingError'));
        });
    }

    private assertOpen(method: string): void {
        if (this.state === 'closed') {
            throw new DOMException(`Cannot call '${method}' on a closed codec.`, 'InvalidStateError');
        }
    }
}

class FakeEncodedAudioChunk {
    public readonly data: Uint8Array;
    constructor(init: { data: Uint8Array }) {
        this.data = init.data;
    }
}

class FakeNode {
    public gain = { value: 1 };
    public port = { postMessage: (block: unknown) => played.push(block) };
    connect(): void {}
    disconnect(): void {}
}

class FakeAudioContext {
    public static created: FakeAudioContext[] = [];
    /** Set to hold every addModule() open until the test settles it. */
    public static hold = false;

    public state: 'running' | 'closed' = 'running';
    public destination = {};
    public finishModule!: () => void;
    public failModule!: (err: Error) => void;
    public audioWorklet = {
        addModule: () =>
            new Promise<void>((resolve, reject) => {
                this.finishModule = resolve;
                this.failModule = reject;
                if (!FakeAudioContext.hold) resolve();
            }),
    };

    constructor() {
        FakeAudioContext.created.push(this);
    }
    createGain(): FakeNode {
        return new FakeNode();
    }
    close(): Promise<void> {
        this.state = 'closed';
        return Promise.resolve();
    }
}

/** First bytes of the packets that produced sound, in order. */
let decoded: number[] = [];
/** What reached the worklet. */
let played: unknown[] = [];
let errors: string[] = [];
let warnings: string[] = [];

/** Every microtask runs before a timer does, so after this the fakes have nothing pending. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const packet = (firstByte: number) => new Uint8Array([firstByte, 1, 2, 3]);

async function push(player: AudioPlayer, ...firstBytes: number[]): Promise<void> {
    for (const b of firstBytes) {
        player.pushFrame(packet(b), 0n, false);
        await settle();
    }
}

async function started(codec: string): Promise<AudioPlayer> {
    const player = own(new AudioPlayer(codec));
    await player.start();
    return player;
}

const decoders = () => FakeAudioDecoder.created;

beforeEach(() => {
    decoded = [];
    played = [];
    errors = [];
    warnings = [];
    FakeAudioDecoder.created = [];
    FakeAudioDecoder.configureThrows = 0;
    FakeAudioContext.created = [];
    FakeAudioContext.hold = false;
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeNode);
    vi.stubGlobal('AudioDecoder', FakeAudioDecoder);
    vi.stubGlobal('EncodedAudioChunk', FakeEncodedAudioChunk);
    class FakeURL extends URL {
        static override createObjectURL = vi.fn(() => 'blob:fake');
        static override revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', FakeURL);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        errors.push(args.map(String).join(' '));
    });
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
    });
});

afterEach(() => {
    stopOwnedPlayers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('AudioPlayer after a decoder error', () => {
    it('plays the packets that follow a rejected one', async () => {
        const player = await started('opus');

        await push(player, 1, REJECTED, 2, 3);

        expect(decoded).toEqual([1, 2, 3]);
        expect(played).toHaveLength(3);
        expect(decoders()).toHaveLength(2);
        expect(decoders()[1]!.configs).toEqual(decoders()[0]!.configs);
    });

    it('drops an empty packet before the decoder sees it', async () => {
        const player = await started('opus');

        await push(player, 1);
        player.pushFrame(new Uint8Array(0), 0n, false);
        await settle();
        await push(player, 2);

        expect(decoded).toEqual([1, 2]);
        expect(decoders()).toHaveLength(1);
        expect(decoders()[0]!.decodeCalls).toHaveLength(2);
        expect(errors).toEqual([]);
    });

    it('says once per session that it dropped an empty packet', async () => {
        const player = await started('opus');
        const empty = () => player.pushFrame(new Uint8Array(0), 0n, false);
        empty();
        await push(player, 1);
        empty();
        empty();

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(/^\[AudioPlayer\] dropped an empty audio packet/);

        player.stop();
        await player.start();
        empty();
        expect(warnings).toHaveLength(2);
    });

    it('ignores an error from a decoder that has been replaced', async () => {
        const player = await started('opus');
        await push(player, REJECTED);
        expect(decoders()).toHaveLength(2);
        const logged = errors.length;

        decoders()[0]!.init.error(new DOMException('late', 'EncodingError'));
        await push(player, 1);

        expect(decoders()).toHaveLength(2);
        expect(decoders()[1]!.state).toBe('configured');
        expect(decoded).toEqual([1]);
        expect(errors).toHaveLength(logged);
    });

    it('closes a frame from a decoder that has been replaced, and does not count it as decoded', async () => {
        const player = await started('opus');
        await push(player, ...Array(MAX_DECODER_ERRORS_IN_A_ROW - 1).fill(REJECTED));
        const late = { numberOfChannels: 2, numberOfFrames: 960, copyTo() {}, close: vi.fn() };

        decoders()[0]!.init.output(late);

        expect(late.close).toHaveBeenCalledTimes(1);
        expect(played).toEqual([]);
        // Still nothing decoded in between, so the next error is the last one.
        await push(player, REJECTED);
        expect(errors.at(-1)).toContain('sound is off');
        expect(decoders()).toHaveLength(MAX_DECODER_ERRORS_IN_A_ROW);
    });

    it('does not play a frame from before a restart', async () => {
        const player = await started('opus');
        player.stop();
        await player.start();
        const late = { numberOfChannels: 2, numberOfFrames: 960, copyTo() {}, close: vi.fn() };

        decoders()[0]!.init.output(late);

        expect(late.close).toHaveBeenCalledTimes(1);
        expect(played).toEqual([]);
    });

    it('rebuilds nothing after stop()', async () => {
        const player = await started('opus');
        player.pushFrame(packet(REJECTED), 0n, false);
        player.stop();
        await settle();
        // The callback itself, in case the browser had already queued it.
        decoders()[0]!.init.error(new DOMException('late', 'EncodingError'));
        await settle();

        expect(decoders()).toHaveLength(1);
        expect(errors).toEqual([]);
    });

    it('gives up on a stream whose every packet is rejected, and says so once', async () => {
        const player = await started('opus');

        await push(player, ...Array(MAX_DECODER_ERRORS_IN_A_ROW * 3).fill(REJECTED));

        expect(decoders()).toHaveLength(MAX_DECODER_ERRORS_IN_A_ROW);
        expect(decoders().every((d) => d.state === 'closed')).toBe(true);
        // One line for the run of errors, one for giving up.
        expect(errors).toHaveLength(2);
        expect(errors[0]).toContain('Decoder error');
        expect(errors[1]).toContain('sound is off');
        expect(errors[1]).toContain('Decoding error');
    });

    it('counts errors in a row: a decoded frame starts the count again', async () => {
        const player = await started('opus');
        const almost = Array(MAX_DECODER_ERRORS_IN_A_ROW - 1).fill(REJECTED);

        await push(player, ...almost, 1, ...almost, 2);

        expect(decoded).toEqual([1, 2]);
        // One line per run of errors, not one per packet.
        expect(errors).toHaveLength(2);
        expect(errors.join('\n')).not.toContain('sound is off');
    });

    it('recovers when decode() throws', async () => {
        const player = await started('opus');

        await push(player, 1, THROWS, 2);

        expect(decoded).toEqual([1, 2]);
        expect(decoders()).toHaveLength(2);
        expect(decoders()[0]!.state).toBe('closed');
        expect(errors).toHaveLength(1);
    });

    it('recovers when configure() throws', async () => {
        FakeAudioDecoder.configureThrows = 1;
        const player = await started('opus');

        await push(player, 1);

        expect(decoded).toEqual([1]);
        expect(decoders()).toHaveLength(2);
        expect(decoders()[0]!.state).toBe('closed');
    });

    it('gives up when configure() always throws', async () => {
        FakeAudioDecoder.configureThrows = Number.POSITIVE_INFINITY;
        const player = await started('opus');

        await push(player, 1, 2);

        expect(decoders()).toHaveLength(MAX_DECODER_ERRORS_IN_A_ROW);
        expect(errors.filter((e) => e.includes('sound is off'))).toHaveLength(1);
    });
});

describe.each(['aac', 'flac'])('AudioPlayer config packets (%s)', (codec) => {
    const configA = new Uint8Array([0x11, 0x90]);
    const configB = new Uint8Array([0x12, 0x10]);

    it('a second config packet reconfigures the same decoder', async () => {
        const player = await started(codec);
        player.pushFrame(configA, 0n, true);
        await push(player, 1);
        player.pushFrame(configB, 0n, true);
        await push(player, 2);

        expect(decoders()).toHaveLength(1);
        expect(decoders()[0]!.configs.map((c) => c.description)).toEqual([configA, configB]);
        expect(decoded).toEqual([1, 2]);
    });

    it('a fresh decoder gets the latest config packet', async () => {
        const player = await started(codec);
        player.pushFrame(configA, 0n, true);
        player.pushFrame(configB, 0n, true);
        await push(player, 1, REJECTED, 2);

        expect(decoders()).toHaveLength(2);
        expect(decoders()[1]!.configs.map((c) => c.description)).toEqual([configB]);
        expect(decoded).toEqual([1, 2]);
    });

    it('an empty config packet does not replace the kept one', async () => {
        const player = await started(codec);
        player.pushFrame(configA, 0n, true);
        player.pushFrame(new Uint8Array(0), 0n, true);
        await push(player, 1);

        expect(decoders()[0]!.configs.map((c) => c.description)).toEqual([configA]);
        expect(decoded).toEqual([1]);
    });

    it('gives up on a config packet the decoder rejects', async () => {
        const player = await started(codec);
        player.pushFrame(packet(REJECTED), 0n, true);
        await settle();

        expect(decoders()).toHaveLength(MAX_DECODER_ERRORS_IN_A_ROW);
        expect(errors.filter((e) => e.includes('sound is off'))).toHaveLength(1);
    });
});

describe.each(['before', 'after'])('AudioPlayer with an empty first config packet, %s start()', (when) => {
    async function startedWithEmptyConfig(codec: string): Promise<AudioPlayer> {
        const player = own(new AudioPlayer(codec));
        if (when === 'before') player.pushFrame(new Uint8Array(0), 0n, true);
        await player.start();
        if (when === 'after') player.pushFrame(new Uint8Array(0), 0n, true);
        await settle();
        return player;
    }

    it('AAC is configured with it and plays', async () => {
        const player = await startedWithEmptyConfig('aac');
        await push(player, 1, 2);

        expect(decoders()).toHaveLength(1);
        expect(decoders()[0]!.configs.map((c) => c.description)).toEqual([new Uint8Array(0)]);
        expect(decoded).toEqual([1, 2]);
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('FLAC logs the config the browser rejects', async () => {
        await startedWithEmptyConfig('flac');

        expect(errors[0]).toContain('Decoder error');
        expect(errors.at(-1)).toContain('sound is off');
        expect(errors.at(-1)).toContain('Unsupported configuration');
    });

    it('a real config packet replaces it', async () => {
        const player = await startedWithEmptyConfig('aac');
        const real = new Uint8Array([0x11, 0x90]);
        player.pushFrame(real, 0n, true);
        await push(player, 1);

        // Both, in order: the empty one was applied, then replaced.
        expect(decoders()[0]!.configs.map((c) => c.description)).toEqual([new Uint8Array(0), real]);
        expect(decoded).toEqual([1]);
    });
});

describe('AudioPlayer.stop() while start() is loading the worklet', () => {
    beforeEach(() => {
        FakeAudioContext.hold = true;
    });

    it('start() ends quietly and leaves no decoder or open context', async () => {
        const player = own(new AudioPlayer('opus'));
        const starting = player.start();
        player.stop();
        FakeAudioContext.created[0]!.finishModule();

        await expect(starting).resolves.toBeUndefined();
        expect(decoders()).toHaveLength(0);
        expect(FakeAudioContext.created.map((c) => c.state)).toEqual(['closed']);
    });

    it('start() ends quietly when the closed context fails the load', async () => {
        const player = own(new AudioPlayer('opus'));
        const starting = player.start();
        player.stop();
        FakeAudioContext.created[0]!.failModule(new Error('context closed'));

        await expect(starting).resolves.toBeUndefined();
        expect(decoders()).toHaveLength(0);
    });

    it('a load that fails on a running player still rejects', async () => {
        const starting = own(new AudioPlayer('opus')).start();
        FakeAudioContext.created[0]!.failModule(new Error('no worklet'));

        await expect(starting).rejects.toThrow('no worklet');
    });

    it('a restart gets the only decoder', async () => {
        const player = own(new AudioPlayer('opus'));
        const first = player.start();
        player.stop();
        const second = player.start();
        for (const context of FakeAudioContext.created) context.finishModule();
        await Promise.all([first, second]);

        expect(decoders()).toHaveLength(1);
        player.stop();
        expect(decoders()[0]!.state).toBe('closed');
        expect(FakeAudioContext.created.map((c) => c.state)).toEqual(['closed', 'closed']);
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
