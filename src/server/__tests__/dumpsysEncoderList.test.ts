import { describe, expect, it } from 'vitest';
import { parseDumpsysEncoders } from '../dumpsysEncoderList';

describe('parseDumpsysEncoders', () => {
    it('keeps upper-case OMX hardware encoders instead of dropping them', () => {
        const output = `
  Encoder "c2.android.avc.encoder" supports
  Encoder "c2.android.hevc.encoder" supports
  Encoder "OMX.Exynos.AVC.Encoder" supports
  Encoder "OMX.Exynos.HEVC.Encoder" supports
  Encoder "OMX.Exynos.VP8.Encoder" supports
  Encoder "OMX.Exynos.VP9.Encoder" supports
  Encoder "OMX.Exynos.AVC.Encoder.secure" supports
  Encoder "c2.android.opus.encoder" supports
  Encoder "OMX.google.aac.encoder" supports
`;
        expect(parseDumpsysEncoders(output)).toEqual({
            videoEncoders: [
                'c2.android.avc.encoder',
                'c2.android.hevc.encoder',
                'OMX.Exynos.AVC.Encoder',
                'OMX.Exynos.HEVC.Encoder',
                'OMX.Exynos.VP8.Encoder',
                'OMX.Exynos.VP9.Encoder',
            ],
            audioEncoders: ['c2.android.opus.encoder', 'OMX.google.aac.encoder'],
        });
    });

    it('finds h264/h265 aliases in any case', () => {
        const output = `
  Encoder "c2.exynos.h264.encoder" supports
  Encoder "OMX.EXAMPLE.H265.Encoder" supports
`;
        expect(parseDumpsysEncoders(output).videoEncoders).toEqual([
            'c2.exynos.h264.encoder',
            'OMX.EXAMPLE.H265.Encoder',
        ]);
    });

    it('ignores encoders that are not video or supported audio codecs', () => {
        const output = `
  Encoder "OMX.Exynos.H263.Encoder" supports
  Encoder "OMX.Exynos.MPEG4.Encoder" supports
  Encoder "OMX.google.g711.encoder" supports
`;
        expect(parseDumpsysEncoders(output)).toEqual({ videoEncoders: [], audioEncoders: [] });
    });

    it('drops .secure encoder variants, which scrcpy cannot open', () => {
        const output = `
  Encoder "OMX.Exynos.AVC.Encoder" supports
  Encoder "OMX.Exynos.AVC.Encoder.secure" supports
  Encoder "OMX.Exynos.HEVC.Encoder.SECURE" supports
`;
        expect(parseDumpsysEncoders(output).videoEncoders).toEqual(['OMX.Exynos.AVC.Encoder']);
    });

    it('keeps names that end with the codec, and names that put the vendor elsewhere', () => {
        const videoEncoders = [
            'OMX.qcom.video.encoder.avc',
            'OMX.qcom.video.encoder.hevc',
            'OMX.qcom.video.encoder.vp8',
            'OMX.MTK.VIDEO.ENCODER.AVC',
            'c2.mtk.hevc.encoder',
            'OMX.google.h264.encoder',
        ];
        const audioEncoders = ['OMX.vendor.audio.encoder.aac'];
        const output = [...videoEncoders, ...audioEncoders].map((n) => `  Encoder "${n}" supports\n`).join('');
        expect(parseDumpsysEncoders(output)).toEqual({ videoEncoders, audioEncoders });
    });

    it('does not take a longer word that contains a codec for the codec', () => {
        expect(parseDumpsysEncoders('  Encoder "OMX.vendor.avcx.encoder" supports\n').videoEncoders).toEqual([]);
        expect(parseDumpsysEncoders('  Encoder "OMX.SEC.naac.enc" supports\n').audioEncoders).toEqual([]);
    });

    it('lists an encoder once when dumpsys names it under two media types', () => {
        const output = `
  Encoder "c2.vendor.hevc.encoder" supports
  Encoder "c2.android.aac.encoder" supports
  Encoder "c2.vendor.hevc.encoder" supports
  Encoder "c2.android.aac.encoder" supports
`;
        expect(parseDumpsysEncoders(output)).toEqual({
            videoEncoders: ['c2.vendor.hevc.encoder'],
            audioEncoders: ['c2.android.aac.encoder'],
        });
    });

    it('returns empty arrays when the output has no encoder lines', () => {
        expect(parseDumpsysEncoders('')).toEqual({ videoEncoders: [], audioEncoders: [] });
        expect(parseDumpsysEncoders('garbage')).toEqual({ videoEncoders: [], audioEncoders: [] });
    });
});
