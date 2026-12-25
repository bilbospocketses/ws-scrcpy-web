import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';

/**
 * adb cannot be started for scrcpy-server at all, as when the server has no file
 * descriptor left. The child node returns then has no streams and reports the
 * failure as an 'error' event; with no listener, that event is an uncaught
 * exception and index.ts exits the whole server. Here only `spawn` is fake, and
 * the real AdbClient sits between it and the session.
 */
vi.mock('child_process', async (importOriginal) => {
    const { withFakeAdb } = await import('./helpers/fakeAdb');
    return withFakeAdb(await importOriginal<typeof import('child_process')>());
});
vi.mock('../ensureScrcpyServerPushed', () => ({ ensureScrcpyServerPushed: async () => undefined }));
vi.mock('../Config', () => ({
    Config: { getInstance: () => ({ adbPath: '/fake/adb.cjs', dependenciesPath: '/deps' }) },
}));
vi.mock('../goog-device/services/ControlCenter', () => ({ ControlCenter: { hasInstance: () => false } }));
vi.mock('../scrcpyServerVersion', () => ({ getInstalledScrcpyServerVersion: () => '4.0' }));

import { waitFor } from '../../testSupport/waitFor';
import { AdbClient } from '../AdbClient';
import { Logger } from '../Logger';
import { liveStreams } from '../liveStreams';
import { ScrcpyConnection, SESSION_FAILED_CLOSE_CODE } from '../ScrcpyConnection';
import { failNextSpawns, uncaughtDuring } from './helpers/fakeAdb';

class FakeWs extends EventEmitter {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public bufferedAmount = 0;
    public close = vi.fn((_code?: number, _reason?: string) => {
        this.readyState = this.CLOSING;
    });
    public send = vi.fn();
    public terminate = vi.fn();
    addEventListener(type: string, listener: (...args: unknown[]) => void): void {
        this.on(type, listener);
    }
}

let connection: ScrcpyConnection | undefined;

beforeEach(() => {
    for (const level of ['info', 'warn', 'error'] as const) {
        vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    for (const method of ['forward', 'reverse', 'removeForward', 'removeReverse'] as const) {
        vi.spyOn(AdbClient.prototype, method).mockResolvedValue(undefined);
    }
});

afterEach(() => {
    connection?.release();
    connection = undefined;
    liveStreams.cancelStop();
    failNextSpawns.length = 0;
    vi.restoreAllMocks();
});

describe('ScrcpyConnection when adb cannot be started for scrcpy-server', () => {
    it.each([
        ['reverse', '34'],
        ['forward', '27'],
    ])('ends the stream with a clear reason and nothing goes uncaught (%s tunnel)', async (_tunnel, sdk) => {
        vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(async (_serial, command) =>
            command.startsWith('getprop') ? sdk : '',
        );
        failNextSpawns.push('EMFILE');
        const ws = new FakeWs();

        const uncaught = await uncaughtDuring(async () => {
            connection = ScrcpyConnection.processRequest(ws as never, {
                action: ACTION.STREAM_SCRCPY,
                url: new URL('http://localhost/?action=stream&udid=device-1'),
                request: {} as never,
            });
            await waitFor(() => expect(ws.close).toHaveBeenCalled());
        });

        expect(uncaught).toEqual([]);
        expect(ws.close.mock.calls).toEqual([[SESSION_FAILED_CLOSE_CODE, 'adb could not be started']]);
    });
});
