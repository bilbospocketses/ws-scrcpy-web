// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../../testSupport/waitFor';
import { WebCodecsPlayer } from '../WebCodecsPlayer';

/**
 * A frame that comes out of the decoder is drawn to fill the canvas: the player
 * really hands it to drawVideoFrame, whose own test covers the sizes.
 */

const h = vi.hoisted(() => ({ output: undefined as ((frame: VideoFrame) => void) | undefined }));

class FakeVideoDecoder {
    public state = 'unconfigured';
    constructor(init: { output: (frame: VideoFrame) => void }) {
        h.output = init.output;
    }
    configure() {
        this.state = 'configured';
    }
    decode() {}
    flush() {
        return Promise.resolve();
    }
    close() {
        this.state = 'closed';
    }
    static isConfigSupported() {
        return Promise.resolve({ supported: true });
    }
}

// SPS (NAL type 7) and PPS, then an IDR slice, each after a 00 00 00 01 start code.
const H264_CONFIG = new Uint8Array([
    0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1e, 0x8c, 0x8d, 0x40, 0xa0, 0x2f, 0xf9, 0x70, 0x11, 0x00, 0x00, 0x00, 1, 0x68, 0xce,
    0x3c, 0x80,
]);
const H264_KEYFRAME = new Uint8Array([0, 0, 0, 1, 0x65, 0x88, 0x84, 0x00]);

describe('WebCodecsPlayer draws what it decodes', () => {
    const drawImage = vi.fn();

    beforeEach(() => {
        drawImage.mockClear();
        vi.stubGlobal('VideoDecoder', FakeVideoDecoder);
        vi.stubGlobal('EncodedVideoChunk', class {});
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            drawImage,
            clearRect: vi.fn(),
            fillRect: vi.fn(),
            measureText: () => ({ actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0 }),
            fillText: vi.fn(),
            save: vi.fn(),
            restore: vi.fn(),
        } as unknown as CanvasRenderingContext2D);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('scales a padded frame, smaller than the canvas, to fill it', async () => {
        const player = new WebCodecsPlayer('udid-draw');
        player.setMetadataSize(1080, 2400);
        player.pushVideoFrame(H264_CONFIG, 0n, true, false);
        player.pushVideoFrame(H264_KEYFRAME, 1n, false, true);

        const frame = { displayWidth: 1072, displayHeight: 2392, codedWidth: 1088, codedHeight: 2400, close: vi.fn() };
        h.output!(frame as unknown as VideoFrame);

        await waitFor(() => expect(frame.close).toHaveBeenCalledTimes(1));
        expect(drawImage.mock.calls).toEqual([[frame, 0, 0, 1080, 2400]]);
        player.stop();
    });
});
