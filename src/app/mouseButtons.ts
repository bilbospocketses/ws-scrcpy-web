/**
 * The bit each `MouseEvent.button` (left, middle, right, back, forward) has in
 * `MouseEvent.buttons`. A USB HID mouse report has the same order, which is not
 * the order of `button`: right comes before middle.
 */
const BUTTON_BITS = [1, 4, 2, 8, 16];

/** That bit for one button, or 0 for a sixth button and up, which neither has. */
export function buttonBit(button: number): number {
    return BUTTON_BITS[button] ?? 0;
}
