// @vitest-environment node

import { once } from 'node:events';
import * as fs from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { CommandControlMessage, FilePushState } from '../../../app/controlMessage/CommandControlMessage';
import { waitFor } from '../../../testSupport/waitFor';

vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return { ...actual, createWriteStream: vi.fn(actual.createWriteStream) };
});
vi.mock('../../AdbClient', () => ({ AdbClient: class {} }));
vi.mock('../../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb' }) },
}));

import { createWriteStream } from 'fs';
import { FilePushReader } from '../filePush/FilePushReader';

const { NEW, START, APPEND, CANCEL } = FilePushState;

/** An upload as far as START: the channel, a way to send the next step, and the temporary file's stream. */
async function begin(): Promise<{ channel: EventTarget; say: (step: object) => void; temp: fs.WriteStream }> {
    let id = 0;
    const channel = Object.assign(new EventTarget(), {
        readyState: 1,
        CLOSING: 2,
        CLOSED: 3,
        send: (data: Buffer) => {
            id ||= data.readInt16BE(0);
        },
        close: () => {},
    });
    FilePushReader.handle('serial-1', channel as unknown as WebSocket);
    const say = (step: object): void => {
        const message = CommandControlMessage.createPushFileCommand({ id, ...step } as never);
        channel.dispatchEvent(new MessageEvent('message', { data: message.toUint8Array() }));
    };
    say({ state: NEW });
    await waitFor(() => expect(id).not.toBe(0), { interval: 1 });
    say({ state: START, fileName: '/sdcard/a.txt', fileSize: 5 });
    return { channel, say, temp: vi.mocked(createWriteStream).mock.results.at(-1)!.value };
}
const closed = async (stream: fs.WriteStream): Promise<void> => {
    if (!stream.closed) await once(stream, 'close');
};

afterEach(() => {
    vi.mocked(createWriteStream).mockClear();
});

it.each<[string, (upload: Awaited<ReturnType<typeof begin>>) => void]>([
    ['is closed at once, before the file is there', ({ channel }) => channel.dispatchEvent(new Event('close'))],
    [
        'is closed with a piece on its way to the disk',
        ({ channel, say }) => {
            say({ state: APPEND, chunk: new Uint8Array(1024) });
            channel.dispatchEvent(new Event('close'));
        },
    ],
    ['is canceled', ({ say }) => say({ state: CANCEL })],
])('an upload that %s leaves no temporary file', async (_how, end) => {
    const upload = await begin();
    end(upload);
    await closed(upload.temp);
    expect(fs.existsSync(upload.temp.path)).toBe(false);
});
