/**
 * Draw a decoded video frame so it fills the canvas.
 *
 * The canvas is sized from scrcpy's metadata (the display size), but the
 * decoder's frame can be a little smaller: encoders align or crop the coded
 * size differently, and `drawImage(frame, 0, 0)` then leaves a black strip on
 * the right or bottom. Always use the nine-argument form with the canvas as the
 * destination, so the frame is scaled to fill.
 *
 * When display and coded sizes differ, the coded rect is the source: the edge
 * H.265 path needs the full coded frame, not just the visible rect.
 */
export function drawVideoFrame(
    ctx: CanvasRenderingContext2D,
    frame: VideoFrame,
    canvasWidth: number,
    canvasHeight: number,
): void {
    const codedMismatch = frame.displayWidth !== frame.codedWidth || frame.displayHeight !== frame.codedHeight;
    const sourceWidth = codedMismatch ? frame.codedWidth : frame.displayWidth;
    const sourceHeight = codedMismatch ? frame.codedHeight : frame.displayHeight;
    ctx.drawImage(frame, 0, 0, sourceWidth, sourceHeight, 0, 0, canvasWidth, canvasHeight);
}
