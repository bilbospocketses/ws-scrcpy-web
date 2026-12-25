import type { IncomingMessage, ServerResponse } from 'http';
import { AdbClient, AdbExecError, type AdbExecErrorKind } from '../AdbClient';
import { Config } from '../Config';
import { Logger } from '../Logger';
import { assertSerial } from '../security/deviceInput';

const log = Logger.for('ScreenshotApi');

export const SCREENSHOT_PATH = '/api/devices/screenshot';
/** How long adb may produce nothing before the capture is given up. */
export const SCREENSHOT_NO_PROGRESS_MS = 20_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** How every PNG starts: the signature, then an IHDR chunk with 13 bytes of data. */
const PNG_START = Buffer.concat([PNG_SIGNATURE, Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR')]);
/** 'IEND', read as one integer. */
const IEND_TYPE = 0x49454e44;
/** The PNG's signature must lie within this much of the output. */
const PNG_SEARCH_BYTES = 8 * 1024;
/**
 * Each PNG header tried can cost a walk over all 32 MiB on the server's only
 * thread, and those 8 KB have room for hundreds. Real output has one.
 */
const MAX_PNG_CANDIDATES = 8;
const LOGGED_OUTPUT_CHARS = 300;

/**
 * What the browser is told. The error itself names the adb path and arguments,
 * so it goes to the log only.
 */
const FAILURE_MESSAGES: Record<AdbExecErrorKind, string> = {
    timeout: 'adb stopped answering while taking the screenshot',
    spawn: 'adb could not be started',
    exit: 'adb could not take the screenshot (the device may be offline or unauthorized)',
    aborted: 'the screenshot was canceled',
    stopped: 'adb is stopped while the server shuts down or an update replaces files',
    unknown: 'the screenshot failed',
};

export function buildScreencapArgs(): string[] {
    return ['screencap', '-p'];
}

/** Whether a chunk type, read as one integer, is four ASCII letters. */
function isChunkType(type: number): boolean {
    for (let shift = 0; shift < 32; shift += 8) {
        const upperCase = (type >>> shift) & 0xdf;
        if (upperCase < 0x41 || upperCase > 0x5a) return false;
    }
    return true;
}

/**
 * The offset just past the PNG that starts at `start`, or undefined when its
 * chunks do not lead to an empty IEND within the output. Walks the chunks by
 * their length and type; their data and CRCs are not checked.
 */
function pngEnd(output: Buffer, start: number): number | undefined {
    let chunk = start + PNG_SIGNATURE.length;
    // A chunk is a 4-byte length, a 4-byte type, the data, and a 4-byte CRC.
    // One that claims more than there is puts the next past the end.
    while (chunk + 12 <= output.length) {
        const length = output.readUInt32BE(chunk);
        const type = output.readUInt32BE(chunk + 4);
        if (!isChunkType(type)) return undefined;
        chunk += 12 + length;
        if (type === IEND_TYPE) return length === 0 ? chunk : undefined;
    }
    return undefined;
}

/**
 * Split `screencap -p` output into the PNG and whatever was printed around it.
 *
 * On Android 14+ with several physical displays, screencap warns on stderr that
 * it was given no display id, and adbd's exec service merges stderr into
 * stdout, so the PNG is not always the whole output. Returns undefined when no
 * complete PNG starts within the first 8 KB, at one of the first
 * MAX_PNG_CANDIDATES headers there.
 */
export function extractPng(output: Buffer): { png: Buffer; prefix: Buffer; suffix: Buffer } | undefined {
    const headerBytes = PNG_START.length - PNG_SIGNATURE.length;
    const searched = output.subarray(0, PNG_SEARCH_BYTES + headerBytes);
    let start = searched.indexOf(PNG_START);
    for (let tried = 0; start !== -1 && tried < MAX_PNG_CANDIDATES; tried++) {
        const end = pngEnd(output, start);
        if (end !== undefined) {
            return {
                png: output.subarray(start, end),
                prefix: output.subarray(0, start),
                suffix: output.subarray(end),
            };
        }
        start = searched.indexOf(PNG_START, start + 1);
    }
    return undefined;
}

/** Device output as one log line: no control characters, so it cannot forge a line of its own. */
function printable(text: string): string {
    return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
}

/**
 * POST /api/devices/screenshot?udid=<serial>[&displayId=0]
 *
 * Returns a native-resolution PNG from `adb exec-out screencap -p`. The command
 * writes to stdout, so the device leaves no file behind.
 *
 * POST, although it changes nothing on the device: a GET could be fired by an
 * image tag on a page served from another port of this host, which carries our
 * cookie and no Origin header.
 *
 * Main display only. A stream's display id is scrcpy's (Android's logical id),
 * while `screencap -d` wants a SurfaceFlinger physical id, so passing one for
 * the other captures the wrong display or none. Any other display is refused.
 *
 * One capture per device at a time, each stopped when its client disconnects:
 * a capture is a child process holding up to 32 MiB. The client of a stopped
 * capture is answered at once, but the device stays taken until that process is
 * gone.
 *
 * Auth follows the normal /api gate: open mode resolves the implicit admin;
 * with sign-in on, the browser must have a session. This is a read-only device
 * action like the stream itself, not an admin action.
 */
export class ScreenshotApi {
    private readonly capturing = new Set<string>();

    constructor(private readonly adb: AdbClient = new AdbClient(Config.getInstance().adbPath)) {}

    async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
        const url = req.url || '';
        if (url.split('?')[0] !== SCREENSHOT_PATH) return false;

        res.setHeader('Content-Type', 'application/json');
        const refuse = (status: number, error: string): true => {
            res.writeHead(status);
            res.end(JSON.stringify({ error }));
            return true;
        };

        if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST');
            return refuse(405, 'method not allowed');
        }

        const params = new URL(url, 'http://localhost').searchParams;
        const udid = params.get('udid');
        if (!udid) return refuse(400, 'udid is required');
        try {
            assertSerial(udid);
        } catch {
            return refuse(400, 'invalid device id');
        }

        const displayId = params.get('displayId');
        if (displayId !== null) {
            if (!/^\d{1,10}$/.test(displayId)) return refuse(400, 'displayId must be a non-negative integer');
            if (Number.parseInt(displayId, 10) !== 0) {
                return refuse(400, 'full-resolution screenshots work on the main display only');
            }
        }

        if (this.capturing.has(udid)) {
            return refuse(409, 'a full-resolution screenshot of this device is already being taken');
        }
        this.capturing.add(udid);
        let childEnded: Promise<boolean> | undefined;
        const abort = new AbortController();
        // 'close' also follows a response that was sent in full.
        const onClose = (): void => {
            if (!res.writableEnded) abort.abort();
        };
        res.on('close', onClose);
        // The client may have left before this handler ran.
        if (res.destroyed) onClose();

        try {
            const output = await this.adb.execOut(udid, buildScreencapArgs(), SCREENSHOT_NO_PROGRESS_MS, abort.signal);
            const found = extractPng(output);
            if (!found) {
                const start = printable(output.subarray(0, PNG_SEARCH_BYTES).toString()).slice(0, LOGGED_OUTPUT_CHARS);
                log.warn(`${udid}: screencap returned ${output.length} bytes that are not a complete PNG: ${start}`);
                return refuse(
                    502,
                    'screencap did not return a PNG (the device may be locked or the display unavailable)',
                );
            }
            if (found.prefix.length > 0) {
                log.info(`${udid}: screencap printed ahead of the PNG: ${printable(found.prefix.toString())}`);
            }
            if (found.suffix.length > 0) {
                // Unlike the prefix, this has no bound of its own.
                const text = printable(found.suffix.subarray(0, PNG_SEARCH_BYTES).toString());
                log.info(`${udid}: screencap printed ${found.suffix.length} bytes after the PNG: ${text}`);
            }
            res.writeHead(200, {
                'Content-Type': 'image/png',
                'Content-Length': String(found.png.length),
                'Content-Disposition': 'attachment; filename="screenshot.png"',
                'Cache-Control': 'no-store',
            });
            res.end(found.png);
            return true;
        } catch (err) {
            if (err instanceof AdbExecError) childEnded = err.childEnded;
            if (abort.signal.aborted) {
                log.info(`${udid}: full-resolution screenshot stopped, the client disconnected`);
                return true;
            }
            const detail = err instanceof Error ? err.message : String(err);
            log.warn(`${udid}: full-resolution screenshot failed: ${printable(detail)}`);
            return refuse(502, FAILURE_MESSAGES[err instanceof AdbExecError ? err.kind : 'unknown']);
        } finally {
            res.off('close', onClose);
            if (childEnded) void this.freeWhenEnded(udid, childEnded);
            else this.capturing.delete(udid);
        }
    }

    private async freeWhenEnded(udid: string, childEnded: Promise<boolean>): Promise<void> {
        if (!(await childEnded)) {
            log.warn(`${udid}: adb is still running after the kill, end not proven`);
        }
        this.capturing.delete(udid);
    }
}
