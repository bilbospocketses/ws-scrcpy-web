// src/app/audio/AudioPlayer.ts
import { PCM_WORKLET_NAME, PCM_WORKLET_SOURCE } from './PcmWorklet';
import { decodeS16LEToFloat32Planar } from './pcmConvert';

/**
 * After this many decoder errors in a row, with nothing decoded in between, the
 * browser is not going to play this stream and the player stops rebuilding.
 */
export const MAX_DECODER_ERRORS_IN_A_ROW = 10;

export class AudioPlayer {
    // Explicit `| undefined` (matching `configData` below) because
    // `exactOptionalPropertyTypes` is on: stop() clears these back to
    // undefined, which a bare `?:` optional does not permit.
    private audioContext?: AudioContext | undefined;
    private decoder?: AudioDecoder | undefined;
    private workletNode?: AudioWorkletNode | undefined;
    private gainNode?: GainNode | undefined;
    private started = false;
    private workletReady = false;
    private configData?: Uint8Array | undefined;
    /** Decoder errors since the last decoded frame. */
    private decoderErrors = 0;
    private emptyPacketLogged = false;

    constructor(private readonly codec: string) {}

    async start(): Promise<void> {
        if (this.started) return;
        this.started = true;

        const context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
        this.audioContext = context;

        // Load worklet via Blob URL
        const blob = new Blob([PCM_WORKLET_SOURCE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
            await context.audioWorklet.addModule(url);
        } catch (err) {
            // stop() closed this context while it was loading: not a failure.
            if (this.audioContext !== context) return;
            throw err;
        } finally {
            URL.revokeObjectURL(url);
        }
        // Stopped, or stopped and started again, during the load: this start is
        // over, and building on would leave nodes and a decoder nobody closes.
        if (this.audioContext !== context) return;

        this.workletNode = new AudioWorkletNode(context, PCM_WORKLET_NAME, {
            outputChannelCount: [2],
        });
        this.gainNode = context.createGain();
        this.workletNode.connect(this.gainNode);
        this.gainNode.connect(context.destination);
        this.workletReady = true;

        // Raw PCM doesn't need a decoder
        if (this.codec === 'raw') return;

        this.createDecoder();
    }

    /** Build a decoder, make it the current one, and configure it if it can be yet. */
    private createDecoder(): void {
        const decoder: AudioDecoder = new AudioDecoder({
            output: (audioData: AudioData) => {
                // From a decoder replaced or stopped since: stale sound, and no sign
                // that the current decoder works.
                if (this.decoder !== decoder) {
                    audioData.close();
                    return;
                }
                this.decoderErrors = 0;
                this.postDecodedAudio(audioData);
            },
            error: (err: DOMException) => {
                this.onDecoderError(decoder, err);
            },
        });
        this.decoder = decoder;
        this.configureDecoder();
    }

    /**
     * WebCodecs closes a decoder that reports an error, and a closed decoder
     * never decodes again, so one rejected packet used to end the sound for the
     * session. Replace it, so that the sound goes on. Packets already queued in
     * the closed decoder are lost with it.
     *
     * Bounded: a browser that rejects every packet of a stream would otherwise
     * have a decoder built for it per packet, forever. After giving up there is
     * no current decoder, which is what makes `pushFrame` drop the rest.
     */
    private onDecoderError(decoder: AudioDecoder, err: unknown): void {
        // Replaced already, or the player was stopped: nothing to recover.
        if (this.decoder !== decoder) return;
        this.decoder = undefined;
        // Already closed when the error callback reports it, but not when
        // decode() or configure() threw.
        if (decoder.state !== 'closed') decoder.close();

        const reason = err instanceof Error ? err.message : String(err);
        this.decoderErrors += 1;
        if (this.decoderErrors >= MAX_DECODER_ERRORS_IN_A_ROW) {
            console.error(
                '[AudioPlayer]',
                `sound is off until the stream is reopened: ${this.decoderErrors} ${this.codec} decoder errors in a ` +
                    `row with nothing decoded in between, the last one: ${reason}`,
            );
            return;
        }
        // Once per run of errors, not once per packet.
        if (this.decoderErrors === 1) {
            console.error('[AudioPlayer] Decoder error, continuing with a new decoder:', reason);
        }
        this.createDecoder();
    }

    private configureDecoder(): void {
        const decoder = this.decoder;
        if (!decoder) return;

        const config: AudioDecoderConfig = {
            codec: this.webCodecsCodecString(),
            sampleRate: 48000,
            numberOfChannels: 2,
        };

        // AAC and FLAC need the config packet as description
        if ((this.codec === 'aac' || this.codec === 'flac') && this.configData) {
            config.description = this.configData;
        }

        // Opus is self-contained; configure immediately
        // AAC/FLAC configure after receiving config packet (configureDecoder called from pushFrame)
        if (this.codec === 'opus' || this.configData) {
            try {
                decoder.configure(config);
            } catch (err) {
                this.onDecoderError(decoder, err);
            }
        }
    }

    private webCodecsCodecString(): string {
        switch (this.codec) {
            case 'opus':
                return 'opus';
            case 'aac':
                return 'mp4a.40.2';
            case 'flac':
                return 'flac';
            default:
                return this.codec;
        }
    }

    private postDecodedAudio(audioData: AudioData): void {
        if (!this.workletReady) {
            audioData.close();
            return;
        }
        const numChannels = audioData.numberOfChannels;
        const numFrames = audioData.numberOfFrames;
        const channels: Float32Array[] = [];
        for (let ch = 0; ch < numChannels; ch++) {
            const channelData = new Float32Array(numFrames);
            audioData.copyTo(channelData, { planeIndex: ch, format: 'f32-planar' });
            channels.push(channelData);
        }
        audioData.close();
        this.workletNode!.port.postMessage(
            { channels, numFrames },
            channels.map((c) => c.buffer),
        );
    }

    pushFrame(data: Uint8Array, pts: bigint, isConfig: boolean): void {
        // A decoder rejects an empty packet, and an empty config must not replace
        // a kept one. An empty FIRST config goes through: Chrome plays AAC that is
        // configured with it, and without any config AAC is never decoded.
        if (data.length === 0 && (!isConfig || this.configData)) {
            if (!this.emptyPacketLogged) {
                this.emptyPacketLogged = true;
                console.warn('[AudioPlayer] dropped an empty audio packet; any more are dropped without a line');
            }
            return;
        }

        if (this.codec === 'raw') {
            this.pushRawPcm(data);
            return;
        }

        if (isConfig) {
            this.configData = new Uint8Array(data);
            // For AAC/FLAC, (re)configure decoder now that we have the config
            if (this.codec === 'aac' || this.codec === 'flac') {
                this.configureDecoder();
            }
            return;
        }

        const decoder = this.decoder;
        if (decoder?.state !== 'configured') return;

        try {
            decoder.decode(
                new EncodedAudioChunk({
                    type: 'key',
                    timestamp: Number(pts),
                    data,
                }),
            );
        } catch (err) {
            this.onDecoderError(decoder, err);
        }
    }

    /** Raw PCM: convert S16LE samples to Float32 and post directly to worklet. */
    private pushRawPcm(data: Uint8Array): void {
        if (!this.workletReady) return;

        const channelCount = 2;
        const channels = decodeS16LEToFloat32Planar(data, channelCount);
        const framesPerChannel = channels[0]?.length ?? 0;

        this.workletNode!.port.postMessage(
            { channels, numFrames: framesPerChannel },
            channels.map((c) => c.buffer),
        );
    }

    async resume(): Promise<void> {
        if (this.audioContext?.state === 'suspended') {
            await this.audioContext.resume();
        }
    }

    setVolume(volume: number): void {
        if (this.gainNode) {
            this.gainNode.gain.value = Math.max(0, Math.min(1, volume));
        }
    }

    /**
     * Tear the player down. Safe to call repeatedly.
     *
     * A single user-initiated stop reaches here twice: `StreamClientScrcpy`
     * calls it directly, and the `demuxer.close()` alongside it triggers a
     * WebSocket `onclose` → `onDisconnected`, which calls it again. A real
     * `AudioContext` rejects a second `close()` with `InvalidStateError:
     * Can't close an AudioContext twice`, and nothing awaits that promise —
     * which is how it surfaced as an uncaught rejection in issue #498.
     *
     * So: guard on state the way the decoder above already did, drop the
     * references so a repeat call has nothing left to act on, and catch the
     * promise in case the browser closed the context out from under us.
     */
    stop(): void {
        if (this.decoder && this.decoder.state !== 'closed') {
            this.decoder.close();
        }
        this.workletNode?.disconnect();
        this.gainNode?.disconnect();
        if (this.audioContext && this.audioContext.state !== 'closed') {
            this.audioContext.close().catch(() => {
                // Already closed elsewhere — nothing to do, and an unhandled
                // rejection here is the exact bug this method is fixing.
            });
        }
        this.decoder = undefined;
        this.workletNode = undefined;
        this.gainNode = undefined;
        this.audioContext = undefined;
        this.started = false;
        this.workletReady = false;
        this.configData = undefined;
        this.decoderErrors = 0;
        this.emptyPacketLogged = false;
    }
}
