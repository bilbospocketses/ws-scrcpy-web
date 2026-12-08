// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureFullResolutionScreenshot, fullResScreenshotUrl } from '../fullResScreenshot';

function stubObjectUrl() {
    const create = vi.fn(() => 'blob:mock-screenshot');
    const revoke = vi.fn();
    (URL as unknown as Record<string, unknown>)['createObjectURL'] = create;
    (URL as unknown as Record<string, unknown>)['revokeObjectURL'] = revoke;
    return { create, revoke };
}

beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('fullResScreenshotUrl', () => {
    it('builds the device route and omits the default display', () => {
        expect(fullResScreenshotUrl('R58N336CRYD')).toBe('/api/devices/screenshot?udid=R58N336CRYD');
        expect(fullResScreenshotUrl('R58N336CRYD', 0)).toBe('/api/devices/screenshot?udid=R58N336CRYD');
    });

    it('adds a non-zero display id', () => {
        expect(fullResScreenshotUrl('10.0.0.5:5555', 2)).toBe(
            '/api/devices/screenshot?udid=10.0.0.5%3A5555&displayId=2',
        );
    });
});

describe('captureFullResolutionScreenshot', () => {
    it('fetches the PNG and starts a download named for the device', async () => {
        const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
        vi.mocked(fetch).mockResolvedValue({
            ok: true,
            status: 200,
            blob: async () => blob,
        } as unknown as Response);
        const { create } = stubObjectUrl();
        let clicked: HTMLAnchorElement | undefined;
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            clicked = this;
        });

        await captureFullResolutionScreenshot('R58N336CRYD', 'SM-A515F', 2);

        expect(fetch).toHaveBeenCalledWith('/api/devices/screenshot?udid=R58N336CRYD&displayId=2', {
            cache: 'no-store',
        });
        expect(create).toHaveBeenCalledWith(blob);
        expect(clicked?.href).toBe('blob:mock-screenshot');
        expect(clicked?.download).toContain('SM-A515F');
        expect(clicked?.download).toMatch(/\.png$/);
    });

    it('surfaces the server error text', async () => {
        vi.mocked(fetch).mockResolvedValue({
            ok: false,
            status: 502,
            json: async () => ({ error: 'device offline' }),
        } as unknown as Response);

        await expect(captureFullResolutionScreenshot('S1', 'Phone')).rejects.toThrow('device offline');
    });

    it('refuses an empty response', async () => {
        vi.mocked(fetch).mockResolvedValue({
            ok: true,
            status: 200,
            blob: async () => new Blob([]),
        } as unknown as Response);
        stubObjectUrl();

        await expect(captureFullResolutionScreenshot('S1', 'Phone')).rejects.toThrow('screenshot was empty');
    });
});
