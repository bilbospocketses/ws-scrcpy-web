import { describe, expect, it, vi } from 'vitest';
import { drawVideoFrame } from '../videoFrameDraw';

function fakeContext() {
    const drawImage = vi.fn();
    return { drawImage } as unknown as CanvasRenderingContext2D & { drawImage: ReturnType<typeof vi.fn> };
}

function frame(sizes: {
    displayWidth: number;
    displayHeight: number;
    codedWidth: number;
    codedHeight: number;
}): VideoFrame {
    return sizes as unknown as VideoFrame;
}

describe('drawVideoFrame', () => {
    it('scales a display-sized frame to fill a larger canvas', () => {
        const ctx = fakeContext();
        const f = frame({ displayWidth: 656, displayHeight: 1456, codedWidth: 656, codedHeight: 1456 });

        drawVideoFrame(ctx, f, 662, 1472);

        expect(ctx.drawImage).toHaveBeenCalledWith(f, 0, 0, 656, 1456, 0, 0, 662, 1472);
    });

    it('uses the coded rect when display and coded differ', () => {
        const ctx = fakeContext();
        const f = frame({ displayWidth: 416, displayHeight: 928, codedWidth: 416, codedHeight: 930 });

        drawVideoFrame(ctx, f, 416, 928);

        expect(ctx.drawImage).toHaveBeenCalledWith(f, 0, 0, 416, 930, 0, 0, 416, 928);
    });

    it('fills an exactly matching canvas without a size change', () => {
        const ctx = fakeContext();
        const f = frame({ displayWidth: 546, displayHeight: 1216, codedWidth: 546, codedHeight: 1216 });

        drawVideoFrame(ctx, f, 546, 1216);

        expect(ctx.drawImage).toHaveBeenCalledWith(f, 0, 0, 546, 1216, 0, 0, 546, 1216);
    });
});
