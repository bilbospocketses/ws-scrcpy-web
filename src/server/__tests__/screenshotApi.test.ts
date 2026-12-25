import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'http';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { AdbClient, AdbExecError, type AdbExecErrorKind } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import {
    buildScreencapArgs,
    extractPng,
    SCREENSHOT_NO_PROGRESS_MS,
    SCREENSHOT_PATH,
    ScreenshotApi,
} from '../api/ScreenshotApi';
import { Logger } from '../Logger';
import { FAKE_PNG as PNG } from './helpers/fakeAdb';

const PNG_SIGNATURE = PNG.subarray(0, 8);
/** Where the fixture's IDAT chunk starts: after the signature and the 25-byte IHDR chunk. */
const IDAT_AT = 33;
const NOTHING = Buffer.alloc(0);

/** A PNG chunk: length, type, data, and a CRC nobody checks. */
function chunk(type: string, data = ''): Buffer {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type, 'latin1'), Buffer.from(data, 'latin1'), Buffer.alloc(4)]);
}

// What Android 14+ screencap prints to stderr on a device with several
// physical displays; adbd merges it into stdout ahead of the PNG.
const MULTI_DISPLAY_WARNING =
    '[Warning] Multiple displays were found, but no display id was specified! Defaulting to the first display found.\n';

function makeReq(method: string, url: string): IncomingMessage {
    return { method, url, headers: {} } as unknown as IncomingMessage;
}

function makeRes() {
    let status = 0;
    const headers: Record<string, string> = {};
    let body: Buffer | undefined;
    const res = Object.assign(new EventEmitter(), {
        writableEnded: false,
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
            res.writableEnded = true;
            if (chunk !== undefined) body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        },
    });
    return {
        res: res as unknown as ServerResponse,
        getStatus: () => status,
        getHeader: (name: string) => headers[name.toLowerCase()],
        getBody: () => body,
        getJson: () => (body ? (JSON.parse(body.toString('utf8')) as Record<string, unknown>) : undefined),
    };
}

function api(execOut: ReturnType<typeof vi.fn>): ScreenshotApi {
    return new ScreenshotApi({ execOut } as unknown as AdbClient);
}

let logged: MockInstance[];
const loggedText = () => logged.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n');

beforeEach(() => {
    logged = (['info', 'warn', 'error'] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation(() => {}),
    );
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('buildScreencapArgs', () => {
    it('captures the default display to stdout', () => {
        expect(buildScreencapArgs()).toEqual(['screencap', '-p']);
    });
});

describe('extractPng', () => {
    it('accepts a complete PNG', () => {
        expect(extractPng(PNG)).toEqual({ png: PNG, prefix: NOTHING, suffix: NOTHING });
    });

    it('rejects short or non-PNG data', () => {
        expect(extractPng(Buffer.from([0x89, 0x50]))).toBeUndefined();
        expect(extractPng(Buffer.from('Error opening display'))).toBeUndefined();
    });

    it('separates text printed ahead of the PNG', () => {
        const prefix = Buffer.from(MULTI_DISPLAY_WARNING);
        expect(extractPng(Buffer.concat([prefix, PNG]))).toEqual({ png: PNG, prefix, suffix: NOTHING });
    });

    it('looks for the signature in the first 8 KB only', () => {
        const atTheEdge = Buffer.alloc(8192 - 8, 'x');
        expect(extractPng(Buffer.concat([atTheEdge, PNG]))?.png).toEqual(PNG);
        expect(extractPng(Buffer.concat([atTheEdge, Buffer.from('x'), PNG]))).toBeUndefined();
    });

    it('rejects a PNG cut short at any byte', () => {
        for (let length = 0; length < PNG.length; length++) {
            expect(extractPng(PNG.subarray(0, length)), `${length} bytes`).toBeUndefined();
        }
    });

    it('rejects a signature that no IHDR chunk of length 13 follows', () => {
        const wrongName = Buffer.from(PNG);
        wrongName.write('IDAT', 12);
        const wrongLength = Buffer.from(PNG);
        wrongLength.writeUInt32BE(14, 8);
        expect(extractPng(wrongName)).toBeUndefined();
        expect(extractPng(wrongLength)).toBeUndefined();
    });

    it('rejects a header and an end with no room for the header data between them', () => {
        const hollow = Buffer.concat([PNG.subarray(0, 16), PNG.subarray(-12)]);
        expect(extractPng(hollow)).toBeUndefined();
    });

    it('separates text printed after the PNG, and returns exactly the PNG', () => {
        const prefix = Buffer.from(MULTI_DISPLAY_WARNING);
        const suffix = Buffer.from('warning: IEND is only a word here\n');
        expect(extractPng(Buffer.concat([prefix, PNG, suffix]))).toEqual({ png: PNG, prefix, suffix });
    });

    it.each([0xffffffff, 0x80000000, 0x7fffffff, PNG.length])(
        'rejects a chunk that claims %i bytes, and still finds a PNG behind it',
        (length) => {
            const absurd = Buffer.from(PNG);
            absurd.writeUInt32BE(length, IDAT_AT);
            expect(extractPng(absurd)).toBeUndefined();
            // Behind it by enough for the smallest length to miss the real one too.
            const prefix = Buffer.concat([absurd, Buffer.alloc(100)]);
            expect(extractPng(Buffer.concat([prefix, PNG]))?.png).toEqual(PNG);
        },
    );

    it('skips a false signature and finds the PNG behind it', () => {
        const prefix = Buffer.concat([Buffer.from('noise '), PNG_SIGNATURE, Buffer.from(' more '), PNG_SIGNATURE]);
        expect(extractPng(Buffer.concat([prefix, PNG]))).toEqual({ png: PNG, prefix, suffix: NOTHING });
    });

    it('rejects an IEND chunk that carries data, and still finds a PNG behind it', () => {
        const withData = Buffer.concat([PNG.subarray(0, -12), chunk('IEND', 'extra')]);
        expect(extractPng(withData)).toBeUndefined();
        expect(extractPng(Buffer.concat([withData, PNG]))).toEqual({ png: PNG, prefix: withData, suffix: NOTHING });
    });

    it.each(['\0\0\0\0', 'ID@T', 'IDA[', 'ID`T', 'IDA{', '\u00c9DAT'])(
        'rejects a chunk whose type is not four ASCII letters (%j), and still finds a PNG behind it',
        (type) => {
            const badType = Buffer.concat([PNG.subarray(0, -12), chunk(type), PNG.subarray(-12)]);
            expect(extractPng(badType)).toBeUndefined();
            expect(extractPng(Buffer.concat([badType, PNG]))?.png).toEqual(PNG);
        },
    );

    it('accepts chunk types of any letter case, first and last letters included', () => {
        const known = Buffer.concat([PNG.subarray(0, -12), chunk('AZaz'), chunk('tEXt', 'text'), PNG.subarray(-12)]);
        expect(extractPng(known)?.png).toEqual(known);
    });

    it('tries 8 PNG headers and no more', () => {
        const falseHeader = PNG.subarray(0, IDAT_AT + 12);
        const behind = (count: number) => extractPng(Buffer.concat([...Array(count).fill(falseHeader), PNG]));
        expect(behind(7)?.png).toEqual(PNG);
        expect(behind(8)).toBeUndefined();
    });
});

describe('ScreenshotApi', () => {
    it('returns the PNG with download/no-store headers', async () => {
        const execOut = vi.fn().mockResolvedValue(PNG);
        const r = makeRes();

        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);

        expect(r.getStatus()).toBe(200);
        expect(r.getHeader('content-type')).toBe('image/png');
        expect(r.getHeader('content-length')).toBe(String(PNG.length));
        expect(r.getHeader('cache-control')).toBe('no-store');
        expect(r.getBody()).toEqual(PNG);
        expect(execOut).toHaveBeenCalledWith(
            'S1',
            ['screencap', '-p'],
            SCREENSHOT_NO_PROGRESS_MS,
            expect.any(AbortSignal),
        );
        expect(loggedText()).toBe('');
    });

    it('returns only the PNG when screencap prints a warning first, and logs the warning', async () => {
        const execOut = vi.fn().mockResolvedValue(Buffer.concat([Buffer.from(MULTI_DISPLAY_WARNING), PNG]));
        const r = makeRes();

        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);

        expect(r.getStatus()).toBe(200);
        expect(r.getHeader('content-length')).toBe(String(PNG.length));
        expect(r.getBody()).toEqual(PNG);
        expect(loggedText()).toContain(MULTI_DISPLAY_WARNING.trim());
    });

    it('returns only the PNG when screencap prints a warning after it, and logs the warning', async () => {
        const execOut = vi.fn().mockResolvedValue(Buffer.concat([PNG, Buffer.from('late\r\nwarning\n')]));
        const r = makeRes();

        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);

        expect(r.getStatus()).toBe(200);
        expect(r.getHeader('content-length')).toBe(String(PNG.length));
        expect(r.getBody()).toEqual(PNG);
        expect(loggedText()).toContain('printed 14 bytes after the PNG: late warning');
    });

    it('accepts the main display named explicitly', async () => {
        const execOut = vi.fn().mockResolvedValue(PNG);
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1&displayId=0`), r.res);
        expect(r.getStatus()).toBe(200);
        expect(execOut.mock.calls[0]?.[1]).toEqual(['screencap', '-p']);
    });

    it('refuses any other display: its id means something else to screencap', async () => {
        const execOut = vi.fn().mockResolvedValue(PNG);
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1&displayId=2`), r.res);
        expect(r.getStatus()).toBe(400);
        expect(r.getJson()).toEqual({ error: 'full-resolution screenshots work on the main display only' });
        expect(execOut).not.toHaveBeenCalled();
    });

    it('requires udid', async () => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', SCREENSHOT_PATH), r.res);
        expect(r.getStatus()).toBe(400);
        expect(r.getJson()).toEqual({ error: 'udid is required' });
        expect(execOut).not.toHaveBeenCalled();
    });

    it('rejects an invalid device id before invoking adb', async () => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=-bad`), r.res);
        expect(r.getStatus()).toBe(400);
        expect(execOut).not.toHaveBeenCalled();
    });

    it('rejects a malformed display id', async () => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1&displayId=2x`), r.res);
        expect(r.getStatus()).toBe(400);
        expect(r.getJson()).toEqual({ error: 'displayId must be a non-negative integer' });
        expect(execOut).not.toHaveBeenCalled();
    });

    it('answers 502 when screencap returns something other than PNG', async () => {
        const execOut = vi.fn().mockResolvedValue(Buffer.from('Error opening display\n'));
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);
        expect(r.getStatus()).toBe(502);
        expect(String(r.getJson()?.['error'])).toMatch(/did not return a PNG/);
    });

    it.each([
        ['a bare signature', PNG_SIGNATURE],
        ['a PNG cut short inside IDAT', PNG.subarray(0, IDAT_AT + 12)],
        ['a PNG cut short inside IEND', PNG.subarray(0, -1)],
    ])('answers 502 for %s', async (_name, output) => {
        const r = makeRes();
        await api(vi.fn().mockResolvedValue(output)).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);
        expect(r.getStatus()).toBe(502);
        expect(String(r.getJson()?.['error'])).toMatch(/did not return a PNG/);
    });

    it('logs the first 300 characters of output that is not a PNG, without control characters', async () => {
        const text = `\u001b[31mError opening\r\ndisplay\u0000\u0007 ${'y'.repeat(400)}`;
        const execOut = vi.fn().mockResolvedValue(Buffer.from(text));
        const r = makeRes();
        await api(execOut).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);

        const line = loggedText();
        expect(line).toContain('Error opening display');
        expect(line).not.toMatch(/\p{Cc}/u);
        const shown = line.slice(line.indexOf('[31mError'));
        expect(shown).toHaveLength(300);
    });

    it.each<[AdbExecErrorKind, string]>([
        ['timeout', 'adb stopped answering while taking the screenshot'],
        ['spawn', 'adb could not be started'],
        ['exit', 'adb could not take the screenshot (the device may be offline or unauthorized)'],
        ['unknown', 'the screenshot failed'],
    ])('answers 502 with a fixed message for an adb %s failure, and logs the detail', async (kind, message) => {
        const failure = new AdbExecError(kind, '/deps/adb', ['exec-out', 'screencap'], new Error('device said no'));
        const r = makeRes();
        await api(vi.fn().mockRejectedValue(failure)).handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);

        expect(r.getStatus()).toBe(502);
        expect(r.getJson()).toEqual({ error: message });
        expect(r.getBody()?.toString()).not.toContain('/deps/adb');
        expect(loggedText()).toContain('/deps/adb');
        expect(loggedText()).toContain('device said no');
    });

    it('answers 502 with a fixed message for an error that did not come from adb', async () => {
        const r = makeRes();
        await api(vi.fn().mockRejectedValue(new Error('ENOENT /deps/adb'))).handle(
            makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`),
            r.res,
        );
        expect(r.getStatus()).toBe(502);
        expect(r.getJson()).toEqual({ error: 'the screenshot failed' });
        expect(loggedText()).toContain('ENOENT /deps/adb');
    });

    it('takes one capture per device at a time', async () => {
        const finish: ((png: Buffer) => void)[] = [];
        const execOut = vi.fn(() => new Promise<Buffer>((resolve) => finish.push(resolve)));
        const screenshots = api(execOut);
        const capture = (udid: string) => {
            const r = makeRes();
            return { r, done: screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=${udid}`), r.res) };
        };

        const first = capture('S1');
        const second = capture('S1');
        await second.done;
        expect(second.r.getStatus()).toBe(409);
        expect(second.r.getJson()).toEqual({
            error: 'a full-resolution screenshot of this device is already being taken',
        });
        expect(execOut).toHaveBeenCalledTimes(1);

        // Another device is not held up.
        const other = capture('S2');
        expect(execOut).toHaveBeenCalledTimes(2);

        finish[0]!(PNG);
        finish[1]!(PNG);
        await Promise.all([first.done, other.done]);
        expect(first.r.getStatus()).toBe(200);
        expect(other.r.getStatus()).toBe(200);

        // The first capture is over, so the device is free again.
        const third = capture('S1');
        expect(execOut).toHaveBeenCalledTimes(3);
        finish[2]!(PNG);
        await third.done;
        expect(third.r.getStatus()).toBe(200);
    });

    it('frees the device after a failed capture', async () => {
        const execOut = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce(PNG);
        const screenshots = api(execOut);
        await screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), makeRes().res);
        const r = makeRes();
        await screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);
        expect(r.getStatus()).toBe(200);
    });

    /** Fail a capture of S1 whose killed adb has not been seen to end. */
    async function failWithAdbStillEnding() {
        let end: (proven: boolean) => void = () => undefined;
        const childEnded = new Promise<boolean>((resolve) => {
            end = resolve;
        });
        const execOut = vi
            .fn()
            .mockRejectedValueOnce(new AdbExecError('timeout', '/deps/adb', [], undefined, childEnded))
            .mockResolvedValue(PNG);
        const screenshots = api(execOut);
        const capture = async () => {
            const r = makeRes();
            await screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), r.res);
            return r.getStatus();
        };
        // The client gets its answer without waiting for that end.
        expect(await capture()).toBe(502);
        expect(await capture()).toBe(409);
        expect(execOut).toHaveBeenCalledTimes(1);
        return { capture, end };
    }

    it('keeps the device until the killed adb has ended', async () => {
        const { capture, end } = await failWithAdbStillEnding();
        end(true);
        await Promise.resolve();
        expect(await capture()).toBe(200);
        expect(loggedText()).not.toContain('end not proven');
    });

    it('frees the device when the end cannot be proven, and says so', async () => {
        const { capture, end } = await failWithAdbStillEnding();
        end(false);
        await Promise.resolve();
        expect(loggedText()).toContain('S1: adb is still running after the kill, end not proven');
        expect(await capture()).toBe(200);
    });

    it('starts nothing for a client that had already gone, and leaves the device free', async () => {
        const adb = new AdbClient('/fake/screenshot-gone/adb');
        const ensureReady = vi
            .spyOn(AdbDaemonManager.getInstance(adb.adbPath), 'ensureReady')
            .mockRejectedValue(new Error('the daemon was asked for'));
        const screenshots = new ScreenshotApi(adb);

        const gone = makeRes();
        // Its 'close' has already fired, so no event is left to tell us.
        Object.assign(gone.res, { destroyed: true });
        await expect(screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), gone.res)).resolves.toBe(true);
        expect(ensureReady).not.toHaveBeenCalled();
        expect(gone.getStatus()).toBe(0);

        const next = makeRes();
        await screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), next.res);
        expect(ensureReady).toHaveBeenCalledTimes(1);
        expect(next.getStatus()).toBe(502);
    });

    it('frees the device when the client leaves while the adb daemon is still starting', async () => {
        let failStartup: (err: Error) => void = () => undefined;
        const readiness = new Promise<void>((_resolve, reject) => {
            failStartup = reject;
        });
        const adb = new AdbClient('/fake/screenshot/adb');
        const ensureReady = vi
            .spyOn(AdbDaemonManager.getInstance(adb.adbPath), 'ensureReady')
            .mockReturnValue(readiness);
        const screenshots = new ScreenshotApi(adb);

        const left = makeRes();
        const first = screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), left.res);
        left.res.emit('close');
        // Nothing but the disconnect can end this: the daemon is still starting.
        await first;
        expect(left.getStatus()).toBe(0);

        const retry = makeRes();
        const second = screenshots.handle(makeReq('POST', `${SCREENSHOT_PATH}?udid=S1`), retry.res);
        expect(retry.getStatus()).toBe(0);
        expect(ensureReady).toHaveBeenCalledTimes(2);

        failStartup(new Error('adb never came up'));
        await second;
        expect(retry.getStatus()).toBe(502);
    });

    it.each(['GET', 'HEAD', 'PUT'])('answers 405 for %s', async (method) => {
        const execOut = vi.fn();
        const r = makeRes();
        await api(execOut).handle(makeReq(method, `${SCREENSHOT_PATH}?udid=S1`), r.res);
        expect(r.getStatus()).toBe(405);
        expect(r.getHeader('allow')).toBe('POST');
        expect(execOut).not.toHaveBeenCalled();
    });

    it('does not claim other URLs', async () => {
        const execOut = vi.fn();
        const apiInstance = api(execOut);
        await expect(apiInstance.handle(makeReq('GET', '/api/devices/labels'), makeRes().res)).resolves.toBe(false);
    });
});
