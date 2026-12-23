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

    it('returns empty arrays when the output has no encoder lines', () => {
        expect(parseDumpsysEncoders('')).toEqual({ videoEncoders: [], audioEncoders: [] });
        expect(parseDumpsysEncoders('garbage')).toEqual({ videoEncoders: [], audioEncoders: [] });
    });
});
