/**
 * Automatic video-codec selection: given what the device can encode and what
 * the browser can decode, pick the pair to stream with.
 *
 * Lives outside `StreamClientScrcpy` so it is unit-testable without the probe
 * request and the full stream lifecycle around it — same reasoning as
 * `scrcpyOptionsFromQuery` on the server side.
 */

/**
 * What identifies a codec inside an Android encoder name: one whole
 * dot-separated part of it, in any case. The part can sit anywhere, the end
 * included: `c2.mtk.hevc.encoder`, `OMX.Exynos.AVC.Encoder`, but also
 * `OMX.qcom.video.encoder.avc`, which a match on `.avc.` never saw.
 * `src/server/dumpsysEncoderList.ts` matches the same way.
 *
 * H.264 and H.265 each have two spellings in the wild, and the difference is
 * not cosmetic: this Pixel 10a reports **both** `c2.android.avc.encoder` (the
 * software one) and `c2.exynos.h264.encoder` (hardware). Matching only `avc`
 * hid the hardware encoder completely and quietly forced every h264 session
 * onto the software path.
 */
export const CODEC_ENCODER_PATTERNS: Record<string, readonly string[]> = {
    h264: ['avc', 'h264'],
    h265: ['hevc', 'h265'],
    av1: ['av1'],
    vp8: ['vp8'],
    vp9: ['vp9'],
};

/** Does this encoder name belong to `codec`, under any of its spellings? */
export function encoderMatchesCodec(encoderName: string, codec: string): boolean {
    const patterns = CODEC_ENCODER_PATTERNS[codec];
    if (!patterns) return false;
    const parts = encoderName.toLowerCase().split('.');
    return patterns.some((p) => parts.includes(p));
}

/**
 * Preference order for automatic selection.
 *
 * H.265 → H.264 → AV1 is unchanged and stays first: those are the codecs with
 * broad hardware encode and browser decode support, and they are what the vast
 * majority of devices should end up on.
 *
 * VP8/VP9 sit at the tail deliberately. They were added for devices that ship
 * no H.264/H.265/AV1 encoder at all, but automatic selection never considered
 * them — it walked the first three and then returned a bare `h264`, handing
 * exactly those devices a codec their hardware cannot produce. Appending them
 * closes that hole without changing what any other device gets, because a
 * device reaching the tail has already failed every entry ahead of it.
 */
export const CODEC_PREFERENCE: readonly string[] = ['h265', 'h264', 'av1', 'vp8', 'vp9'];

/**
 * Last resort when no codec in the preference order is usable.
 *
 * Still H.264: it is the one codec essentially every device and browser has
 * some path for, so it remains the best blind guess. Reaching it now means
 * genuinely nothing matched, rather than "the device only does VP8/VP9".
 */
export const FALLBACK_CODEC = 'h264';

/**
 * Recognise the *software* encoders rather than enumerating hardware vendors.
 *
 * This used to be an allow-list of vendor markers —
 * `.mtk.|.qcom.|.exynos.|.intel.|.nvidia.` — which meant every SoC nobody had
 * thought of silently fell through to a software encoder: Amlogic (very common
 * in Android TV boxes), HiSilicon, Rockchip, and anything shipped since. The
 * gap was invisible in testing because both TV Streamers here are MediaTek and
 * both phones Exynos, so they all matched.
 *
 * Inverting it fails safe. Android's software codecs are named by a short,
 * stable convention (`c2.android.*`, and the legacy `OMX.google.*`), so
 * anything else is vendor silicon whether or not we have heard of it.
 */
const SOFTWARE_ENCODER_RE = /(^|\.)c2\.android\.|^omx\.google\./i;

/** Whether this is one of Android's own software encoders. */
export function isSoftwareEncoder(encoderName: string): boolean {
    return SOFTWARE_ENCODER_RE.test(encoderName);
}

export interface CodecChoice {
    videoCodec: string;
    encoderName?: string | undefined;
}

/** Does this device report any encoder for `codec`? */
export function deviceHasEncoderFor(videoEncoders: readonly string[], codec: string): boolean {
    return videoEncoders.some((e) => encoderMatchesCodec(e, codec));
}

/** Best encoder for `codec` on this device — hardware if one is offered. */
export function pickEncoderForCodec(videoEncoders: readonly string[], codec: string): string | undefined {
    const matching = videoEncoders.filter((e) => encoderMatchesCodec(e, codec));
    return matching.find((e) => !isSoftwareEncoder(e)) ?? matching[0];
}

/** The part of a device's saved video settings that says what to encode with. */
export interface SavedVideo {
    codec?: string | undefined;
    settings?: Record<string, unknown> | undefined;
}

function savedEncoderOf(saved: SavedVideo | undefined): string | undefined {
    const name = saved?.settings?.['encoderName'];
    return typeof name === 'string' && name ? name : undefined;
}

/**
 * The codec a saved video row means. Rows written up to 0.5.13 have no codec of
 * their own, only the encoder that was chosen, so there it is the codec that
 * encoder belongs to.
 */
export function savedCodecOf(saved: SavedVideo | undefined): string | undefined {
    if (saved?.codec) return saved.codec;
    const encoderName = savedEncoderOf(saved);
    if (!encoderName) return undefined;
    return CODEC_PREFERENCE.find((codec) => encoderMatchesCodec(encoderName, codec));
}

/**
 * What to stream with for a saved row, given the encoders the device has now.
 * scrcpy refuses an encoder name the device does not know ("Unknown encoder"),
 * so a name is only ever sent when this device just listed it.
 *
 * - The codec has no encoder on the device: undefined, for automatic selection.
 * - The saved encoder is gone or is another codec's: the best one for the codec.
 * - No encoder was saved ("device default"): the codec alone.
 * - The device's encoders are unknown (no answer, or an answer that lists
 *   none): the codec alone.
 */
export function resolveSavedChoice(
    saved: SavedVideo | undefined,
    videoEncoders: readonly string[] | undefined,
): CodecChoice | undefined {
    const videoCodec = savedCodecOf(saved);
    if (!videoCodec) return undefined;
    if (!videoEncoders?.length) return { videoCodec };
    if (!deviceHasEncoderFor(videoEncoders, videoCodec)) return undefined;
    const encoderName = savedEncoderOf(saved);
    if (!encoderName) return { videoCodec };
    if (videoEncoders.includes(encoderName) && encoderMatchesCodec(encoderName, videoCodec)) {
        return { videoCodec, encoderName };
    }
    return { videoCodec, encoderName: pickEncoderForCodec(videoEncoders, videoCodec) };
}

/**
 * Walk the preference order and return the first codec the device can encode
 * and the browser can decode, together with the encoder to ask for.
 *
 * `canDecode` is injected rather than imported so the browser probe can be
 * substituted in tests; it is asked only about codecs the device can actually
 * produce, so a device with one encoder costs one probe rather than five.
 */
export async function chooseCodec(
    videoEncoders: readonly string[],
    canDecode: (codec: string) => Promise<boolean>,
    log: (message: string) => void = () => {},
): Promise<CodecChoice> {
    for (const codec of CODEC_PREFERENCE) {
        if (!deviceHasEncoderFor(videoEncoders, codec)) continue;
        if (!(await canDecode(codec))) {
            log(`Device has ${codec} encoder but browser cannot decode it`);
            continue;
        }
        const encoderName = pickEncoderForCodec(videoEncoders, codec);
        log(`Auto-detected: codec=${codec}, encoder=${encoderName}`);
        return { videoCodec: codec, encoderName };
    }
    return { videoCodec: FALLBACK_CODEC };
}

/**
 * Selection with no device information — used when the encoder probe fails.
 *
 * Browser support is the only signal available, so this is speculative for
 * every codec it can return; the device may not be able to encode the answer.
 * It walks the same preference order so the two paths cannot disagree about
 * what "preferred" means.
 */
export async function chooseCodecWithoutProbe(
    canDecode: (codec: string) => Promise<boolean>,
    log: (message: string) => void = () => {},
): Promise<CodecChoice> {
    for (const codec of CODEC_PREFERENCE) {
        if (await canDecode(codec)) {
            log(`Auto-detected best codec (no probe): ${codec}`);
            return { videoCodec: codec };
        }
    }
    return { videoCodec: FALLBACK_CODEC };
}
