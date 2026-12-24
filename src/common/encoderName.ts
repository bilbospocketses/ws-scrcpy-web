/**
 * Whether an Android encoder name contains one of `markers` as a whole
 * dot-separated part, in any case and at any position.
 *
 * The one matcher for encoder names, video and audio, server and browser.
 * Matching `.avc.` needs a dot on both sides, so it misses a name that ends
 * with its codec (`OMX.qcom.video.encoder.avc`); matching a bare `aac` also
 * finds it inside a vendor's own word (`OMX.SEC.naac.enc`).
 */
export function encoderNameHasPart(encoderName: string, markers: readonly string[]): boolean {
    const parts = encoderName.toLowerCase().split('.');
    return markers.some((marker) => parts.includes(marker));
}
