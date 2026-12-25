import { describe, expect, it, vi } from 'vitest';
import {
    CODEC_PREFERENCE,
    chooseCodec,
    chooseCodecWithoutProbe,
    deviceHasEncoderFor,
    encoderMatchesCodec,
    isSoftwareEncoder,
    pickEncoderForCodec,
    resolveSavedChoice,
    savedCodecOf,
} from '../codecSelection';

/**
 * VP8/VP9 shipped for devices that offer no H.264, H.265 or AV1 encoder — but
 * automatic selection only ever looked at those three and then returned a bare
 * `h264` when none matched. So the exact devices the feature was added for
 * were handed a codec their hardware cannot produce, and the manual dropdown
 * was the only way to reach it.
 *
 * These tests pin the preference order (H.265 → H.264 → AV1 first, unchanged)
 * and the new tail that closes the hole.
 */

/** Browser that decodes everything. */
const decodesAll = () => Promise.resolve(true);

/** Browser that decodes only the listed codecs. */
const decodesOnly =
    (...codecs: string[]) =>
    (codec: string) =>
        Promise.resolve(codecs.includes(codec));

/** Browser that decodes the first list and gives no answer about the second; to anything else it says no. */
const answers = (yes: string[], untold: string[]) => (codec: string) =>
    Promise.resolve(untold.includes(codec) ? undefined : yes.includes(codec));

const SW_VP8 = 'c2.android.vp8.encoder';
const SW_VP9 = 'c2.android.vp9.encoder';
const SW_AVC = 'c2.android.avc.encoder';
const HW_AVC = 'c2.exynos.avc.encoder';
const HW_HEVC = 'c2.mtk.hevc.encoder';

describe('CODEC_PREFERENCE', () => {
    it('keeps H.265, H.264 and AV1 ahead of VP8 and VP9', () => {
        expect(CODEC_PREFERENCE).toEqual(['h265', 'h264', 'av1', 'vp8', 'vp9']);
    });
});

describe('chooseCodec', () => {
    it('prefers h265 when the device and browser both support it', async () => {
        const result = await chooseCodec([HW_HEVC, SW_AVC], decodesAll);
        expect(result?.videoCodec).toBe('h265');
        expect(result?.encoderName).toBe(HW_HEVC);
    });

    it('selects vp8 on a device whose only encoder is vp8', async () => {
        const result = await chooseCodec([SW_VP8], decodesAll);
        expect(result?.videoCodec).toBe('vp8');
        expect(result?.encoderName).toBe(SW_VP8);
    });

    it('selects vp9 on a device whose only encoder is vp9', async () => {
        const result = await chooseCodec([SW_VP9], decodesAll);
        expect(result?.videoCodec).toBe('vp9');
        expect(result?.encoderName).toBe(SW_VP9);
    });

    it('still prefers h264 over vp9 when the device offers both', async () => {
        const result = await chooseCodec([SW_AVC, SW_VP9], decodesAll);
        expect(result?.videoCodec).toBe('h264');
    });

    it('falls through to vp9 when the browser refuses the codecs ahead of it', async () => {
        const result = await chooseCodec([SW_AVC, SW_VP9], decodesOnly('vp9'));
        expect(result?.videoCodec).toBe('vp9');
        expect(result?.encoderName).toBe(SW_VP9);
    });

    it('chooses nothing when the browser refuses every codec the device offers', async () => {
        await expect(chooseCodec([SW_VP8], decodesOnly('av1'))).resolves.toBeUndefined();
        await expect(chooseCodec([SW_AVC], decodesOnly('av1', 'vp8', 'vp9'))).resolves.toBeUndefined();
    });

    it('chooses nothing, not h264, when the browser plays h264 but refuses all that the device offers', async () => {
        await expect(chooseCodec([SW_VP8], decodesOnly('h264'))).resolves.toBeUndefined();
    });

    it('returns the bare h264 fallback for a device that reports no encoders', async () => {
        await expect(chooseCodec([], decodesAll)).resolves.toEqual({ videoCodec: 'h264' });
        await expect(chooseCodec([], decodesOnly('h264'))).resolves.toEqual({ videoCodec: 'h264' });
    });

    it('chooses nothing for a device that reports no encoders when the browser refuses h264', async () => {
        await expect(chooseCodec([], decodesOnly('vp9'))).resolves.toBeUndefined();
    });

    it('returns the bare h264 fallback when the browser cannot tell', async () => {
        await expect(chooseCodec([HW_HEVC, SW_AVC], () => Promise.resolve(undefined))).resolves.toEqual({
            videoCodec: 'h264',
        });
    });

    it('takes the codec the browser cannot tell about over an h264 it refuses', async () => {
        await expect(chooseCodec([SW_AVC, SW_VP9], answers([], ['vp9']))).resolves.toEqual({
            videoCodec: 'vp9',
            encoderName: SW_VP9,
        });
    });

    it('does not ask the browser about codecs the device cannot encode', async () => {
        const canDecode = vi.fn(() => Promise.resolve(true));
        await chooseCodec([SW_VP8], canDecode);
        expect(canDecode).toHaveBeenCalledTimes(1);
        expect(canDecode).toHaveBeenCalledWith('vp8');
    });
});

describe('chooseCodecWithoutProbe', () => {
    it('takes the first codec in the order that the browser decodes', async () => {
        await expect(chooseCodecWithoutProbe(decodesAll)).resolves.toEqual({ videoCodec: 'h265' });
        await expect(chooseCodecWithoutProbe(decodesOnly('vp8', 'vp9'))).resolves.toEqual({ videoCodec: 'vp8' });
    });

    it('returns the h264 fallback when the browser cannot tell', async () => {
        await expect(chooseCodecWithoutProbe(() => Promise.resolve(undefined))).resolves.toEqual({
            videoCodec: 'h264',
        });
    });

    it('takes a codec the browser cannot tell about over an h264 it refuses', async () => {
        await expect(chooseCodecWithoutProbe(answers([], ['vp8']))).resolves.toEqual({ videoCodec: 'vp8' });
    });

    it('chooses nothing when the browser refuses every codec', async () => {
        await expect(chooseCodecWithoutProbe(decodesOnly())).resolves.toBeUndefined();
    });
});

/**
 * Encoder names have more than one spelling, and vendors we had not enumerated
 * were being treated as software.
 *
 * The Pixel 10a used for this work reports its hardware AVC encoder as
 * `c2.exynos.h264.encoder` — scrcpy's own `list_encoders` shows it — while our
 * matching only looked for `.avc.`. The result was that the hardware encoder
 * was invisible end to end and every h264 session silently used
 * `c2.android.avc.encoder` instead.
 */
describe('encoder name spellings', () => {
    const HW_H264_ALT = 'c2.exynos.h264.encoder';

    it('recognises both h264 spellings', () => {
        expect(encoderMatchesCodec('c2.android.avc.encoder', 'h264')).toBe(true);
        expect(encoderMatchesCodec(HW_H264_ALT, 'h264')).toBe(true);
    });

    it('recognises both h265 spellings', () => {
        expect(encoderMatchesCodec('c2.mtk.hevc.encoder', 'h265')).toBe(true);
        expect(encoderMatchesCodec('c2.vendor.h265.encoder', 'h265')).toBe(true);
    });

    it('does not confuse h264 and h265', () => {
        expect(encoderMatchesCodec(HW_H264_ALT, 'h265')).toBe(false);
        expect(encoderMatchesCodec('c2.mtk.hevc.encoder', 'h264')).toBe(false);
    });

    it('sees the device as having h264 when only the alternate spelling is present', () => {
        expect(deviceHasEncoderFor([HW_H264_ALT], 'h264')).toBe(true);
    });

    it('prefers the hardware encoder over the software one for h264', () => {
        // The real list from the Pixel: both are present, and the hardware one
        // used to lose because its name says h264 rather than avc.
        expect(pickEncoderForCodec([SW_AVC, HW_H264_ALT], 'h264')).toBe(HW_H264_ALT);
    });
});

describe('isSoftwareEncoder', () => {
    it('identifies Android own software encoders', () => {
        expect(isSoftwareEncoder('c2.android.avc.encoder')).toBe(true);
        expect(isSoftwareEncoder('c2.android.vp9.encoder')).toBe(true);
        expect(isSoftwareEncoder('OMX.google.h264.encoder')).toBe(true);
    });

    it('treats vendor silicon as hardware, including SoCs never enumerated here', () => {
        // The old allow-list named only mtk/qcom/exynos/intel/nvidia, so these
        // fell through to the software path on the devices that have them.
        expect(isSoftwareEncoder('c2.amlogic.avc.encoder')).toBe(false);
        expect(isSoftwareEncoder('c2.hisi.hevc.encoder')).toBe(false);
        expect(isSoftwareEncoder('c2.rk.avc.encoder')).toBe(false);
        expect(isSoftwareEncoder('c2.exynos.h264.encoder')).toBe(false);
        expect(isSoftwareEncoder('OMX.qcom.video.encoder.avc')).toBe(false);
        expect(isSoftwareEncoder('c2.some.future.vendor.encoder')).toBe(false);
    });

    it('prefers an unenumerated vendor encoder over the software one', () => {
        expect(pickEncoderForCodec(['c2.android.avc.encoder', 'c2.amlogic.avc.encoder'], 'h264')).toBe(
            'c2.amlogic.avc.encoder',
        );
        expect(pickEncoderForCodec(['c2.android.hevc.encoder', 'c2.rk.hevc.encoder'], 'h265')).toBe(
            'c2.rk.hevc.encoder',
        );
    });

    it('does not mistake a vendor named like google for a software encoder', () => {
        // `OMX.google.` is anchored, so a vendor string merely containing it
        // mid-name is not swept up.
        expect(isSoftwareEncoder('c2.notgoogle.avc.encoder')).toBe(false);
    });
});

describe('pickEncoderForCodec', () => {
    it('prefers a hardware encoder over the software one', () => {
        expect(pickEncoderForCodec([SW_AVC, HW_AVC], 'h264')).toBe(HW_AVC);
    });

    it('takes the software encoder when no hardware one is offered', () => {
        expect(pickEncoderForCodec([SW_AVC], 'h264')).toBe(SW_AVC);
    });

    it('matches vp8 and vp9 encoders without crossing them over', () => {
        expect(pickEncoderForCodec([SW_VP8, SW_VP9], 'vp8')).toBe(SW_VP8);
        expect(pickEncoderForCodec([SW_VP8, SW_VP9], 'vp9')).toBe(SW_VP9);
    });

    it('returns undefined when the device has no encoder for the codec', () => {
        expect(pickEncoderForCodec([SW_AVC], 'vp9')).toBeUndefined();
    });
});

/** Vendors put the codec in different places in the name, the last one included. */
describe('encoderMatchesCodec matches a whole dot-separated part of the name', () => {
    it.each([
        ['OMX.qcom.video.encoder.avc', 'h264'],
        ['OMX.qcom.video.encoder.hevc', 'h265'],
        ['OMX.qcom.video.encoder.vp8', 'vp8'],
        ['OMX.MTK.VIDEO.ENCODER.AVC', 'h264'],
        ['c2.mtk.hevc.encoder', 'h265'],
        ['OMX.google.h264.encoder', 'h264'],
        ['OMX.Exynos.HEVC.Encoder', 'h265'],
    ])('%s is an encoder for %s and for nothing else', (name, codec) => {
        expect(CODEC_PREFERENCE.filter((c) => encoderMatchesCodec(name, c))).toEqual([codec]);
    });

    it('does not match a codec that is only part of a longer word', () => {
        expect(encoderMatchesCodec('OMX.vendor.avcx.encoder', 'h264')).toBe(false);
        expect(encoderMatchesCodec('OMX.vendor.xvp9.encoder', 'vp9')).toBe(false);
    });
});

describe('savedCodecOf', () => {
    it('is the saved codec, whatever the encoder says', () => {
        expect(savedCodecOf({ codec: 'vp8', settings: { encoderName: SW_AVC } })).toBe('vp8');
    });

    it('is the codec of the saved encoder when no codec was stored (0.5.13)', () => {
        expect(savedCodecOf({ settings: { encoderName: SW_AVC } })).toBe('h264');
        expect(savedCodecOf({ settings: { encoderName: 'OMX.qcom.video.encoder.hevc' } })).toBe('h265');
    });

    it('is undefined when nothing in the row names a codec', () => {
        expect(savedCodecOf(undefined)).toBeUndefined();
        expect(savedCodecOf({ settings: {} })).toBeUndefined();
        expect(savedCodecOf({ settings: { encoderName: 'OMX.vendor.mystery' } })).toBeUndefined();
    });
});

describe('resolveSavedChoice', () => {
    const saved = { codec: 'h264', settings: { encoderName: SW_AVC } };

    it('keeps a saved codec and encoder the device still has', () => {
        expect(resolveSavedChoice(saved, [HW_AVC, SW_AVC])).toEqual({ videoCodec: 'h264', encoderName: SW_AVC });
    });

    it('replaces an encoder that is gone, or belongs to another codec, with the best one for the codec', () => {
        expect(
            resolveSavedChoice({ codec: 'h264', settings: { encoderName: 'OMX.Gone.AVC' } }, [SW_AVC, HW_AVC]),
        ).toEqual({ videoCodec: 'h264', encoderName: HW_AVC });
        expect(resolveSavedChoice({ codec: 'h264', settings: { encoderName: HW_HEVC } }, [HW_HEVC, SW_AVC])).toEqual({
            videoCodec: 'h264',
            encoderName: SW_AVC,
        });
    });

    it('keeps a blank encoder blank', () => {
        expect(resolveSavedChoice({ codec: 'h264', settings: {} }, [HW_AVC])).toEqual({ videoCodec: 'h264' });
    });

    it('drops a codec the device has no encoder for', () => {
        expect(resolveSavedChoice(saved, [HW_HEVC])).toBeUndefined();
    });

    it('sends the codec alone when the device encoders are unknown', () => {
        expect(resolveSavedChoice(saved, undefined)).toEqual({ videoCodec: 'h264' });
        // A probe that lists nothing has not said the device has nothing.
        expect(resolveSavedChoice(saved, [])).toEqual({ videoCodec: 'h264' });
    });

    it('is undefined when no codec was saved', () => {
        expect(resolveSavedChoice(undefined, [SW_AVC])).toBeUndefined();
    });
});
