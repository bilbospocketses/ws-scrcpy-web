import type { IncomingMessage, ServerResponse } from 'http';
import { AdbClient } from '../AdbClient';
import { Config } from '../Config';
import { Logger } from '../Logger';
import { assertSerial } from '../security/deviceInput';

const log = Logger.for('ScreenshotApi');

export const SCREENSHOT_PATH = '/api/devices/screenshot';
export const SCREENSHOT_TIMEOUT_MS = 20_000;
const MAX_SCREENSHOT_BYTES = 32 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function buildScreencapArgs(displayId?: number): string[] {
    const args = ['screencap', '-p'];
    if (typeof displayId === 'number' && displayId > 0) {
        args.push('-d', String(displayId));
    }
    return args;
}

export function isPng(bytes: Buffer): boolean {
    if (bytes.length < PNG_SIGNATURE.length) return false;
    return PNG_SIGNATURE.every((byte, i) => bytes[i] === byte);
}

/**
 * GET /api/devices/screenshot?udid=<serial>[&displayId=<id>]
 *
 * Returns a native-resolution PNG from `adb exec-out screencap -p`. The command
 * writes to stdout, so the device leaves no file behind. `displayId` is passed
 * to `screencap -d` only when non-zero (Android 10+ supports it).
 *
 * Auth follows the normal /api gate: open mode resolves the implicit admin;
 * with sign-in on, the browser must have a session. This is a read-only device
 * action like the stream itself, not an admin action.
 */
export class ScreenshotApi {
    constructor(private readonly adb: AdbClient = new AdbClient(Config.getInstance().adbPath)) {}

    async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
        const url = req.url || '';
        if (url.split('?')[0] !== SCREENSHOT_PATH) return false;

        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'GET') {
            res.setHeader('Allow', 'GET');
            res.writeHead(405);
            res.end(JSON.stringify({ error: 'method not allowed' }));
            return true;
        }

        const params = new URL(url, 'http://localhost').searchParams;
        const udid = params.get('udid');
        if (!udid) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: 'udid is required' }));
            return true;
        }
        try {
            assertSerial(udid);
        } catch {
            res.writeHead(400);
            res.end(JSON.stringify({ error: 'invalid device id' }));
            return true;
        }

        const rawDisplayId = params.get('displayId');
        let displayId: number | undefined;
        if (rawDisplayId !== null) {
            if (!/^\d{1,10}$/.test(rawDisplayId)) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: 'displayId must be a non-negative integer' }));
                return true;
            }
            displayId = Number.parseInt(rawDisplayId, 10);
        }

        try {
            const screenshot = await this.adb.execOut(udid, buildScreencapArgs(displayId), SCREENSHOT_TIMEOUT_MS);
            if (screenshot.length > MAX_SCREENSHOT_BYTES) {
                res.writeHead(502);
                res.end(JSON.stringify({ error: 'screenshot is too large' }));
                return true;
            }
            if (!isPng(screenshot)) {
                log.warn(`${udid}: screencap returned ${screenshot.length} bytes without a PNG signature`);
                res.writeHead(502);
                res.end(
                    JSON.stringify({
                        error: 'screencap did not return a PNG (the device may be locked or the display unavailable)',
                    }),
                );
                return true;
            }
            res.writeHead(200, {
                'Content-Type': 'image/png',
                'Content-Length': String(screenshot.length),
                'Content-Disposition': 'attachment; filename="screenshot.png"',
                'Cache-Control': 'no-store',
            });
            res.end(screenshot);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            log.warn(`${udid}: full-resolution screenshot failed: ${message}`);
            res.writeHead(502);
            res.end(JSON.stringify({ error: message }));
        }
        return true;
    }
}
