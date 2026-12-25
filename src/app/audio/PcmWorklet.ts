export const PCM_WORKLET_NAME = 'pcm-worklet';

/**
 * Plays the decoded blocks in order, with silence when there are none.
 *
 * CATCHING UP. After a stall of the connection the held-back sound arrives in a
 * burst and would be played at normal speed, so all of the sound after it would
 * stay late to the end of the stream. A long queue alone is no reason to drop
 * anything, though: on a connection that stalls again and again it is what
 * bridges the next stall. What tells the two apart is the LOWEST the queue gets.
 * A queue that keeps running empty is in use. A length it has not gone below for
 * SURPLUS_SECONDS is only delay, and that much is dropped, down to KEEP.
 *
 * The lowest is taken per second played. A second whose lowest is higher than
 * that of any before it, by more than KEEP, means the burst is still coming in,
 * so the count starts again: otherwise a slow burst would be dropped in several
 * skips.
 *
 * AFTER A SUSPENSION. process() is not called while the AudioContext is suspended,
 * so the queue left from before is old. AudioPlayer keeps the newest sound itself
 * meanwhile, and sends `keepNewest` behind it when the context runs again.
 */
export const PCM_WORKLET_SOURCE = `
const SURPLUS_SECONDS = 10;
const LIMIT = 0.2 * sampleRate;
const KEEP = 0.1 * sampleRate;

class PcmWorkletProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this._queue = [];
        this._queued = 0;
        this._secondFrames = 0;
        this._secondLowest = Infinity;
        this._restartCount();
        this.port.onmessage = (e) => {
            if (e.data.keepNewest !== undefined) {
                this._keepNewest(e.data.keepNewest);
                return;
            }
            this._queue.push({
                channels: e.data.channels,
                numFrames: e.data.numFrames,
                offset: 0,
            });
            this._queued += e.data.numFrames;
        };
    }

    process(inputs, outputs) {
        const output = outputs[0];
        if (!output || !output.length) return true;
        const frameCount = output[0].length;
        const outChannels = output.length;
        let written = 0;

        while (written < frameCount && this._queue.length > 0) {
            const block = this._queue[0];
            const remaining = block.numFrames - block.offset;
            const toWrite = Math.min(frameCount - written, remaining);

            for (let ch = 0; ch < outChannels; ch++) {
                const src = ch < block.channels.length ? block.channels[ch] : block.channels[0];
                output[ch].set(src.subarray(block.offset, block.offset + toWrite), written);
            }

            written += toWrite;
            block.offset += toWrite;
            this._queued -= toWrite;

            if (block.offset >= block.numFrames) {
                this._queue.shift();
            }
        }

        // Fill remaining with silence (underrun)
        if (written < frameCount) {
            for (let ch = 0; ch < outChannels; ch++) {
                output[ch].fill(0, written);
            }
        }

        this._secondLowest = Math.min(this._secondLowest, this._queued);
        this._secondFrames += frameCount;
        if (this._secondFrames >= sampleRate) {
            this._endSecond(this._secondLowest);
            this._secondFrames = 0;
            this._secondLowest = Infinity;
        }

        return true;
    }

    _endSecond(lowest) {
        if (lowest <= LIMIT) {
            this._restartCount();
            return;
        }
        if (lowest > this._highest + KEEP) this._restartCount();
        this._highest = Math.max(this._highest, lowest);
        this._lowest = Math.min(this._lowest, lowest);
        this._seconds += 1;
        if (this._seconds < SURPLUS_SECONDS) return;
        this._drop(this._lowest - KEEP);
        this._restartCount();
    }

    _restartCount() {
        this._seconds = 0;
        this._lowest = Infinity;
        this._highest = 0;
    }

    // Whole blocks, oldest first, never more than \`frames\` and never the last one.
    _drop(frames) {
        let count = 0;
        let dropped = 0;
        while (count < this._queue.length - 1) {
            const block = this._queue[count];
            const next = dropped + block.numFrames - block.offset;
            if (next > frames) break;
            dropped = next;
            count += 1;
        }
        this._queue.splice(0, count);
        this._queued -= dropped;
    }

    // Whole blocks, oldest first, until no more than \`frames\` are left or only the last one is.
    _keepNewest(frames) {
        let count = 0;
        while (this._queued > frames && count < this._queue.length - 1) {
            const block = this._queue[count];
            this._queued -= block.numFrames - block.offset;
            count += 1;
        }
        this._queue.splice(0, count);
        this._secondFrames = 0;
        this._secondLowest = Infinity;
        this._restartCount();
    }
}

registerProcessor('${PCM_WORKLET_NAME}', PcmWorkletProcessor);
`;
