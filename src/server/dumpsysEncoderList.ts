import type { ScrcpyEncoders } from './scrcpyEncoderList';

/**
 * Parse the encoder list out of `dumpsys media.player`.
 *
 * Sample lines:
 *
 *   Encoder "c2.android.avc.encoder" supports
 *   Encoder "OMX.Exynos.AVC.Encoder" supports
 *
 * Android names hardware encoders in upper case (`OMX.Exynos.AVC.Encoder`)
 * and Codec2/software ones in lower case (`c2.android.avc.encoder`). Matching
 * the codec marker case-sensitively therefore drops every OMX encoder and
 * leaves only the `c2.android.*` software ones, which is exactly how the
 * config-stream encoder dropdown ended up offering `c2.android.avc.encoder`
 * and nothing else.
 *
 * A marker matches one whole dot-separated part of the name, wherever it sits:
 * Qualcomm puts the codec last (`OMX.qcom.video.encoder.avc`). The browser side
 * matches the same way (`encoderMatchesCodec` in `codecSelection.ts`).
 *
 * dumpsys prints an encoder once per media type it supports, so a name can come
 * up more than once; it is listed once, where it first appears.
 */
const VIDEO_CODEC_MARKERS = ['avc', 'h264', 'hevc', 'h265', 'av1', 'vp8', 'vp9'];
const AUDIO_CODEC_MARKERS = ['opus', 'aac', 'flac'];

export function parseDumpsysEncoders(output: string): ScrcpyEncoders {
    const videoEncoders: string[] = [];
    const audioEncoders: string[] = [];
    const regex = /Encoder "([^"]+)" supports/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(output)) !== null) {
        const name = match[1];
        if (name === undefined) continue;
        const parts = name.toLowerCase().split('.');
        if (VIDEO_CODEC_MARKERS.some((c) => parts.includes(c))) {
            // Some devices expose a widevine/WFD `.secure` variant beside the
            // normal encoder (e.g. OMX.Exynos.AVC.Encoder.secure). scrcpy
            // cannot open it — it reports `Video encoder type ... does not
            // match codec type` — so never offer it in the dropdown.
            if (parts.at(-1) === 'secure') continue;
            if (!videoEncoders.includes(name)) videoEncoders.push(name);
        } else if (AUDIO_CODEC_MARKERS.some((c) => parts.includes(c))) {
            if (!audioEncoders.includes(name)) audioEncoders.push(name);
        }
    }
    return { videoEncoders, audioEncoders };
}
