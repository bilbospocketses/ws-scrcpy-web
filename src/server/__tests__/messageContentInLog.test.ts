import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../testSupport/waitFor';

/** A message that fails is logged by its size or its kind. What it says is in no log call. */

const { log, MARK } = vi.hoisted(() => ({
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    MARK: 'MARK-of-the-message',
}));

vi.mock('../Logger', () => ({ Logger: { for: () => log } }));
vi.mock('../Config', () => ({ Config: { getInstance: () => ({ adbPath: 'adb' }) } }));
vi.mock('../AdbClient', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../AdbClient')>()),
    AdbClient: class {
        devices = () => Promise.resolve([]);
        // Asked before a push whether a folder has the name.
        shell = () => Promise.resolve('');
        push = (_serial: string, _local: string, remote: string) => Promise.reject(new Error(`cannot push ${remote}`));
    },
}));
vi.mock('../goog-device/AdbUtils', () => ({
    AdbUtils: { pipeStatToStream: (_serial: string, path: string) => Promise.reject(new Error(`no "${path}"`)) },
}));

import { CommandControlMessage, FilePushState } from '../../app/controlMessage/CommandControlMessage';
import { FilePushReader } from '../goog-device/filePush/FilePushReader';
import { DeviceTracker } from '../goog-device/mw/DeviceTracker';
import { FileListing } from '../goog-device/mw/FileListing';
import { ControlCenter } from '../goog-device/services/ControlCenter';

class FakeChannel extends EventTarget {
    public readonly CONNECTING = 0;
    public readonly OPEN = 1;
    public readonly CLOSING = 2;
    public readonly CLOSED = 3;
    public readyState = 1;
    public readonly send = vi.fn<(data: string | Buffer) => void>();
    /** What FileListing does with a request. */
    public request: (params: { channel: FakeChannel; data: ArrayBuffer }) => void = () => {};
    on(_name: string, listener: typeof this.request): void {
        this.request = listener;
    }
    close(): void {
        if (this.readyState === this.CLOSED) return;
        this.readyState = this.CLOSED;
        this.dispatchEvent(new CloseEvent('close', { code: 1000 }));
    }
    receive(data: unknown): void {
        this.dispatchEvent(new MessageEvent('message', { data }));
    }
}

const center = ControlCenter.getInstance();

function command(udid: string): string {
    return JSON.stringify({ id: 1, type: 'update_interfaces', data: { udid } });
}

/** The error lines, as text, once there is one. None of all log calls holds the mark. */
async function errorLines(): Promise<string> {
    await waitFor(() => expect(log.error).toHaveBeenCalled());
    const all = Object.values(log).flatMap((method) => method.mock.calls);
    for (const mark of [MARK, 'MARK']) expect(all.flat().map(String).join('\n')).not.toContain(mark);
    return log.error.mock.calls.flat().map(String).join('\n');
}

function openFiles(): FakeChannel {
    const channel = new FakeChannel();
    const serial = Buffer.from('serial-1');
    const head = Buffer.alloc(4);
    head.writeInt32LE(serial.length);
    const data = Uint8Array.from(Buffer.concat([head, serial])).buffer;
    expect(FileListing.processChannel(channel as never, 'FSLS', data)).toBeDefined();
    return channel;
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

describe('the log of a message that fails has none of its content', () => {
    it('a device list command: its size, and the kind of the error', async () => {
        vi.spyOn(center, 'runCommand').mockRejectedValue(new TypeError(`no such thing: ${command(MARK)}`));
        const channel = new FakeChannel();
        new DeviceTracker(channel as never);
        const text = command(MARK);

        channel.receive(text);

        const lines = await errorLines();
        expect(lines).toContain(`${text.length} bytes`);
        expect(lines).toContain('TypeError');
        channel.close();
    });

    it('a device list command for a device that is not there', async () => {
        const channel = new FakeChannel();
        new DeviceTracker(channel as never);

        channel.receive(command(MARK));

        expect(await errorLines()).toContain('not connected');
        channel.close();
    });

    it('a file request with a command that does not exist', async () => {
        openFiles().request({ channel: new FakeChannel(), data: Uint8Array.from(Buffer.from('MARK')).buffer });

        expect(await errorLines()).toContain('Wrong command');
    });

    it('a file request that fails', async () => {
        const path = Buffer.from(`/sdcard/${MARK}`);
        const length = Buffer.alloc(4);
        length.writeUInt32LE(path.length);
        const data = Uint8Array.from(Buffer.concat([Buffer.from('STAT'), length, path])).buffer;

        openFiles().request({ channel: new FakeChannel(), data });

        const lines = await errorLines();
        expect(lines).toContain('STAT');
        expect(lines).toContain('serial-1');
    });

    it('an upload that fails', async () => {
        const channel = new FakeChannel();
        FilePushReader.handle('serial-1', channel as never);
        const push = async (
            params: Parameters<typeof CommandControlMessage.createPushFileCommand>[0],
        ): Promise<void> => {
            const answers = channel.send.mock.calls.length;
            channel.receive(Uint8Array.from(CommandControlMessage.createPushFileCommand(params).toUint8Array()).buffer);
            if (params.state !== FilePushState.FINISH) {
                await waitFor(() => expect(channel.send.mock.calls.length).toBe(answers + 1));
            }
        };
        await push({ id: 0, state: FilePushState.NEW });
        const id = (channel.send.mock.calls[0]![0] as Buffer).readInt16BE(0);
        await push({ id, state: FilePushState.START, fileName: `/sdcard/${MARK}`, fileSize: 1 });
        await push({ id, state: FilePushState.APPEND, chunk: Uint8Array.of(1) });
        await push({ id, state: FilePushState.FINISH });

        const lines = await errorLines();
        expect(lines).toContain('Push error');
        expect(lines).toContain('serial-1');
    });
});
