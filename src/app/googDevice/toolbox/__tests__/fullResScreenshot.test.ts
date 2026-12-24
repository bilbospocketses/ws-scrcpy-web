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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('fullResScreenshotUrl', () => {
    it('builds the device route', () => {
        expect(fullResScreenshotUrl('R58N336CRYD')).toBe('/api/devices/screenshot?udid=R58N336CRYD');
        expect(fullResScreenshotUrl('10.0.0.5:5555')).toBe('/api/devices/screenshot?udid=10.0.0.5%3A5555');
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

        await captureFullResolutionScreenshot('R58N336CRYD', 'SM-A515F', 0);

        expect(fetch).toHaveBeenCalledWith('/api/devices/screenshot?udid=R58N336CRYD', {
            method: 'POST',
            cache: 'no-store',
        });
        expect(create).toHaveBeenCalledWith(blob);
        expect(clicked?.href).toBe('blob:mock-screenshot');
        expect(clicked?.download).toContain('SM-A515F');
        expect(clicked?.download).toMatch(/\.png$/);
    });

    it('releases the object URL a second after the download starts, not before', async () => {
        vi.useFakeTimers();
        vi.mocked(fetch).mockResolvedValue({
            ok: true,
            status: 200,
            blob: async () => new Blob([new Uint8Array([0x89])]),
        } as unknown as Response);
        const { revoke } = stubObjectUrl();
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

        await captureFullResolutionScreenshot('S1', 'Phone');

        expect(click).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(999);
        expect(revoke).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(revoke.mock.calls).toEqual([['blob:mock-screenshot']]);
    });

    it('refuses any display but the main one before sending a request', async () => {
        await expect(captureFullResolutionScreenshot('S1', 'Phone', 2)).rejects.toThrow(
            'full-resolution screenshots work on the main display only',
        );
        expect(fetch).not.toHaveBeenCalled();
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
