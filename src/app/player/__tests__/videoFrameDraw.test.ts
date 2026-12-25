import { describe, expect, it, vi } from 'vitest';
import { drawVideoFrame, MAX_ALIGNMENT_PADDING } from '../videoFrameDraw';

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

        expect(ctx.drawImage.mock.calls).toEqual([[f, 0, 0, 662, 1472]]);
    });

    it('uses the coded rect when display and coded differ by more than padding', () => {
        const ctx = fakeContext();
        const f = frame({ displayWidth: 1280, displayHeight: 720, codedWidth: 1920, codedHeight: 1088 });

        drawVideoFrame(ctx, f, 1920, 1080);

        expect(ctx.drawImage.mock.calls).toEqual([[f, 0, 0, 1920, 1088, 0, 0, 1920, 1080]]);
    });

    it('fills an exactly matching canvas without a size change', () => {
        const ctx = fakeContext();
        const f = frame({ displayWidth: 546, displayHeight: 1216, codedWidth: 546, codedHeight: 1216 });

        drawVideoFrame(ctx, f, 546, 1216);

        expect(ctx.drawImage.mock.calls).toEqual([[f, 0, 0, 546, 1216]]);
    });

    it('fills the canvas from a frame whose coded size only adds alignment padding', () => {
        const ctx = fakeContext();
        const f = frame({ displayWidth: 1920, displayHeight: 1080, codedWidth: 1920, codedHeight: 1088 });

        drawVideoFrame(ctx, f, 1920, 1080);

        expect(ctx.drawImage.mock.calls).toEqual([[f, 0, 0, 1920, 1080]]);
    });

    it('fills the canvas from a VP9 frame of a 1080x2400 phone, which decodes 1152 wide', () => {
        const ctx = fakeContext();
        const f = frame({ displayWidth: 1080, displayHeight: 2400, codedWidth: 1152, codedHeight: 2400 });

        drawVideoFrame(ctx, f, 1080, 2400);

        expect(ctx.drawImage.mock.calls).toEqual([[f, 0, 0, 1080, 2400]]);
    });

    it.each([
        ['the most padding there can be, in both', 128, 128, true],
        ['one pixel more in width', 129, 0, false],
        ['one pixel more in height', 0, 129, false],
        ['coded narrower than display', -1, 0, false],
        ['coded shorter than display', 0, -1, false],
    ])('draws the line at alignment padding: %s', (_name, extraWidth, extraHeight, isPadding) => {
        expect(MAX_ALIGNMENT_PADDING).toBe(128);
        const ctx = fakeContext();
        const [codedWidth, codedHeight] = [1000 + extraWidth, 2000 + extraHeight];
        const f = frame({ displayWidth: 1000, displayHeight: 2000, codedWidth, codedHeight });

        drawVideoFrame(ctx, f, 500, 900);

        expect(ctx.drawImage.mock.calls).toEqual([
            isPadding ? [f, 0, 0, 500, 900] : [f, 0, 0, codedWidth, codedHeight, 0, 0, 500, 900],
        ]);
    });
});
