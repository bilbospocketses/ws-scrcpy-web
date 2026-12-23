import type { IncomingMessage, ServerResponse } from 'http';
import { describe, expect, it, vi } from 'vitest';
import type { AdbClient } from '../AdbClient';
import { buildScreencapArgs, isPng, SCREENSHOT_PATH, SCREENSHOT_TIMEOUT_MS, ScreenshotApi } from '../api/ScreenshotApi';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);

function makeReq(method: string, url: string): IncomingMessage {
    return { method, url, headers: {} } as unknown as IncomingMessage;
}

function makeRes() {
    let status = 0;
    const headers: Record<string, string> = {};
    let body: Buffer | undefined;
    const res = {
        writeHead(code: number, h?: Record<string, string>) {
            status = code;
            if (h) {
                for (const [name, value] of Object.entries(h)) headers[name.toLowerCase()] = value;
            }
            return res;
        },
        setHeader(name: string, value: string) {
            headers[name.toLowerCase()] = value;
        },
        end(chunk?: Buffer | string) {
            if (chunk !== undefined) body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        },
    } as unknown as ServerResponse;
    return {
        res,
        getStatus: () => status,
        getHeader: (name: string) => headers[name.toLowerCase()],
        getBody: () => body,
        getJson: () => (body ? (JSON.parse(body.toString('utf8')) as Record<string, unknown>) : undefined),
    };
}

function api(execOut: ReturnType<typeof vi.fn>): ScreenshotApi {
    return new ScreenshotApi({ execOut } as unknown as AdbClient);
}

describe('buildScreencapArgs', () => {
    it('captures the default display to stdout', () => {
        expect(buildScreencapArgs()).toEqual(['screencap', '-p']);
        expect(buildScreencapArgs(0)).toEqual(['screencap', '-p']);
    });

    it('passes -d for a non-zero display', () => {
        expect(buildScreencapArgs(2)).toEqual(['screencap', '-p', '-d', '2']);
    });
});

describe('isPng', () => {
    it('accepts the PNG signature', () => {
        expect(isPng(PNG)).toBe(true);
    });

    it('rejects short or non-PNG data', () => {
        expect(isPng(Buffer.from([0x89, 0x50]))).toBe(false);
        expect(isPng(Buffer.from('Error opening display'))).toBe(false);
    });
});

describe('ScreenshotApi', () => {
    it('returns the PNG with download/no-store headers', async () => {
        const execOut = vi.fn().mockResolvedValue(PNG);
        const r = makeRes();

        await api(execOut).handle(makeReq('GET', `${SCREENSHOT_PATH}?udid=S1`), r.res);

        expect(r.getStatus()).toBe(200);
        expect(r.getHeader('content-type')).toBe('image/png');
        expect(r.getHeader('content-length')).toBe(String(PNG.length));
        expect(r.getHeader('cache-control')).toBe('no-store');
        expect(r.getBody()).toEqual(PNG);
        expect(execOut).toHaveBeenCalledWith('S1', ['screencap', '-p'], SCREENSHOT_TIMEOUT_MS);
    });

    it('passes the stream display id through', async () => {
        const execOut = vi.fn().mockResolvedValue(PNG);
        const r = makeRes();
        await api(execOut).handle(makeReq('GET', `${SCREENSHOT_PATH}?udid=S1&displayId=2`), r.res);
        expect(execOut).toHaveBeenCalledWith('S1', ['screencap', '-p', '-d', '2'], SCREENSHOT_TIMEOUT_MS);
    });

    it('requires udid', async () => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq('GET', SCREENSHOT_PATH), r.res);
        expect(r.getStatus()).toBe(400);
        expect(r.getJson()).toEqual({ error: 'udid is required' });
        expect(execOut).not.toHaveBeenCalled();
    });

    it('rejects an invalid device id before invoking adb', async () => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq('GET', `${SCREENSHOT_PATH}?udid=-bad`), r.res);
        expect(r.getStatus()).toBe(400);
        expect(execOut).not.toHaveBeenCalled();
    });

    it('rejects a malformed display id', async () => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq('GET', `${SCREENSHOT_PATH}?udid=S1&displayId=2x`), r.res);
        expect(r.getStatus()).toBe(400);
        expect(execOut).not.toHaveBeenCalled();
    });

    it('answers 502 when screencap returns something other than PNG', async () => {
        const execOut = vi.fn().mockResolvedValue(Buffer.from('Error opening display\n'));
        const r = makeRes();
        await api(execOut).handle(makeReq('GET', `${SCREENSHOT_PATH}?udid=S1`), r.res);
        expect(r.getStatus()).toBe(502);
        expect(String(r.getJson()?.['error'])).toMatch(/did not return a PNG/);
    });

    it('answers 502 with the adb failure text', async () => {
        const execOut = vi.fn().mockRejectedValue(new Error('adb exit (path=/deps/adb, args="exec-out screencap -p")'));
        const r = makeRes();
        await api(execOut).handle(makeReq('GET', `${SCREENSHOT_PATH}?udid=S1`), r.res);
        expect(r.getStatus()).toBe(502);
        expect(r.getJson()?.['error']).toBe('adb exit (path=/deps/adb, args="exec-out screencap -p")');
    });

    it('answers 405 for non-GET', async () => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);
        expect(r.getStatus()).toBe(405);
        expect(r.getHeader('allow')).toBe('GET');
    });

    it('does not claim other URLs', async () => {
        const execOut = vi.fn();
        const apiInstance = api(execOut);
        await expect(apiInstance.handle(makeReq('GET', '/api/devices/labels'), makeRes().res)).resolves.toBe(false);
    });
});
