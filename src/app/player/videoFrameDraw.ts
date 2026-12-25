/**
 * The most a frame's coded size may exceed its display size, in either
 * dimension, and still count as alignment padding (1080 becomes 1088).
 *
 * 128 comes from VP9, the widest padding measured: decoded by Edge and Chrome
 * 159 on Linux, its frames carried 64 to 94 extra pixels of width (1080 became
 * 1152). The H.265 mismatch seen in Edge, below, is far larger: 640 by 368.
 */
export const MAX_ALIGNMENT_PADDING = 128;

function isAlignmentPadding(coded: number, display: number): boolean {
    const extra = coded - display;
    return extra >= 0 && extra <= MAX_ALIGNMENT_PADDING;
}

/**
 * Draw a decoded video frame on the canvas, which is sized from scrcpy's
 * metadata and can be a few pixels larger than the frame.
 *
 * With equal sizes, or a coded size that only adds alignment padding, the frame
 * is scaled to fill the canvas. A coded source rect must not be used there:
 * `drawImage` measures its source in display pixels, clips a larger rect to the
 * frame and shrinks the destination with it, which left a strip of the canvas
 * bare.
 *
 * A larger mismatch keeps the coded source rect, because of what was seen with
 * H.265 in Edge: scaling the frame to the canvas (cbab0381) was reverted as
 * making Edge worse (880f05cb), and the coded rect was then added for a frame of
 * display size 1280x720 and coded size 1920x1088 (48a4b408). It is kept for
 * lack of a check with a real H.265 stream in Edge, not because it is proven
 * right: a constructed 1280x720 / 1920x1080 frame in Edge and Chrome 159 on
 * Linux paints only part of the canvas with it.
 */
export function drawVideoFrame(
    ctx: CanvasRenderingContext2D,
    frame: VideoFrame,
    canvasWidth: number,
    canvasHeight: number,
): void {
    const { codedWidth, codedHeight, displayWidth, displayHeight } = frame;
    if (isAlignmentPadding(codedWidth, displayWidth) && isAlignmentPadding(codedHeight, displayHeight)) {
        ctx.drawImage(frame, 0, 0, canvasWidth, canvasHeight);
    } else {
        ctx.drawImage(frame, 0, 0, codedWidth, codedHeight, 0, 0, canvasWidth, canvasHeight);
    }
}
