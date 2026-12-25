import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The device list of one connection, with the real control center behind it. adb's first answer comes by hand. */

const { log, adb } = vi.hoisted(() => ({
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    adb: { answer: (): void => {} },
}));

vi.mock('../Logger', () => ({ Logger: { for: () => log } }));
vi.mock('../Config', () => ({ Config: { getInstance: () => ({ adbPath: 'adb' }) } }));
vi.mock('../AdbClient', () => {
    let first: Promise<unknown[]> | undefined;
    return {
        AdbClient: class {
            devices(): Promise<unknown[]> {
                first ??= new Promise((resolve) => {
                    adb.answer = () => {
                        first = undefined;
                        resolve([]);
                    };
                });
                return first;
            }
        },
    };
});

import { DeviceTracker } from '../goog-device/mw/DeviceTracker';
import { ControlCenter } from '../goog-device/services/ControlCenter';

class FakeChannel extends EventTarget {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public readonly send = vi.fn<(text: string) => void>();
    close(): void {
        if (this.readyState === this.CLOSED) return;
        this.readyState = this.CLOSED;
        this.dispatchEvent(new CloseEvent('close', { code: 1000 }));
    }
    /** The types of the messages it was sent. */
    types(): string[] {
        return this.send.mock.calls.map(([text]) => JSON.parse(text).type);
    }
}

const center = ControlCenter.getInstance();
const DEVICE = { udid: 'serial-1' } as never;

function open(): { channel: FakeChannel; tracker: DeviceTracker } {
    const channel = new FakeChannel();
    return { channel, tracker: new DeviceTracker(channel as never) };
}

function listeners(): number {
    return (center as unknown as { emitter: { listenerCount(name: string): number } }).emitter.listenerCount('device');
}

async function answer(): Promise<void> {
    adb.answer();
    await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    for (const method of Object.values(log)) method.mockReset();
});

afterEach(() => {
    center.release();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('DeviceTracker', () => {
    it('sends the list, then the updates, until it is closed', async () => {
        const { channel } = open();
        expect(channel.send).not.toHaveBeenCalled();

        await answer();
        center.emit('device', DEVICE);
        expect(channel.types()).toEqual(['devicelist', 'device']);

        channel.close();
        expect(listeners()).toBe(0);
    });

    it.each(['once', 'twice'])(
        'stays out of the center when it is closed %s before the center is ready',
        async (times) => {
            const getDevices = vi.spyOn(center, 'getDevices');
            const early = open();
            const live = open();
            early.channel.close();
            if (times === 'twice') early.tracker.release();

            await answer();
            center.emit('device', DEVICE);

            expect(listeners(), 'only the live one').toBe(1);
            expect(getDevices, 'only for the live one').toHaveBeenCalledTimes(1);
            expect(early.channel.send).not.toHaveBeenCalled();
            expect(live.channel.types()).toEqual(['devicelist', 'device']);
            live.channel.close();
            expect(listeners()).toBe(0);
        },
    );
});
