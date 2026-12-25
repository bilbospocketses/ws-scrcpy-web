// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelCode } from '../../../../common/ChannelCode';
import { Multiplexer } from '../../../../packages/multiplexer/Multiplexer';
import { DIR, FakeFileDevice, FILE } from '../../../../testSupport/fakeFileDevice';
import { FakeFileServer } from '../../../../testSupport/fakeFileServer';
import { waitFor } from '../../../../testSupport/waitFor';
import { ManagerClient } from '../../../client/ManagerClient';
import { FilePushState } from '../../../controlMessage/CommandControlMessage';
import { DragAndDropHandler } from '../../DragAndDropHandler';
import FilePushHandler from '../../filePush/FilePushHandler';
import { FilePushResponseStatus } from '../../filePush/FilePushResponseStatus';
import { ListFilesModal } from '../ListFilesModal';
import { buildMultiplexUrl } from '../multiplexConnection';

// A saved icon size sends the modal straight to the file browser.
vi.mock('../../../client/SettingsService', () => ({
    settingsService: {
        loadGlobal: async () => {},
        getGlobalCached: () => ({ iconSize: 24 }),
        patchGlobal: async () => {},
    },
}));

const TMP = '/data/local/tmp';

let device: FakeFileDevice;
let server: FakeFileServer;
let modal: ListFilesModal;

const el = <T extends HTMLElement>(selector: string): T => modal['dialog'].querySelector<T>(selector)!;
const footer = (): string | null => el('.lf-footer-info').textContent;
const until = (check: () => void): Promise<void> => waitFor(check, { interval: 1 });
/** Let everything already on its way arrive: messages are microtasks, a handshake is one task. */
const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0));
};
/** Answer the device's listings until the list is on screen. */
const listed = (): Promise<void> =>
    until(() => {
        device.answer();
        expect(footer()).toBe('2 items');
    });
const names = (): (string | null)[] =>
    [...modal['dialog'].querySelectorAll('.list-files-row-name')].map((e) => e.textContent);
/** The line in place of the files. */
const message = (): string | null | undefined => el('.list-files-loading')?.textContent;
const crumb = (name: string): HTMLElement =>
    [...modal['dialog'].querySelectorAll<HTMLElement>('.list-files-breadcrumb-segment')].find(
        (e) => e.textContent === name,
    )!;
const openPicker = (): void => el('[title="icon size preference"]').click();
const pick = (): void => el('.list-files-size-picker-controls button').click();
const dropFile = (...names: string[]): Event => {
    const files = names.map((name) => new File(['hello'], name));
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { files } });
    modal['bodyEl'].dispatchEvent(event);
    return event;
};
const pickFile = (name: string): void => {
    const input = el<HTMLInputElement>('input[type="file"]');
    Object.defineProperty(input, 'files', {
        configurable: true,
        value: [new File(['hello'], name)],
    });
    input.dispatchEvent(new Event('change'));
};
const dropListeners = (): number => DragAndDropHandler['listeners'].size;
/** Whether × asks before it closes the dialog. */
const asks = (): boolean => {
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    modal['confirmClose']();
    return ask.mock.calls.length > 0;
};

/** The device list's connection, which the dialog shares when there is one. */
async function connectDeviceList(): Promise<void> {
    const url = buildMultiplexUrl({});
    const socket = new WebSocket(url);
    socket.addEventListener('close', () => ManagerClient.sockets.delete(url));
    const multiplexer = Multiplexer.wrap(socket);
    ManagerClient.sockets.set(url, multiplexer);
    multiplexer.createChannel(new TextEncoder().encode(ChannelCode.GTRC));
    await until(() => expect(multiplexer.readyState).toBe(1));
}
async function open(): Promise<void> {
    modal = new ListFilesModal('serial-1', 'Pixel', {});
    await vi.dynamicImportSettled();
    await until(() => expect(modal['bodyEl'].firstChild).not.toBeNull());
}
/** As in the app: beside the device list, and with the start folder shown. */
async function openBesideDeviceList(): Promise<void> {
    await connectDeviceList();
    await open();
    await listed();
}

beforeEach(() => {
    device = new FakeFileDevice({
        [TMP]: [
            ['apps', DIR],
            ['a.txt', FILE],
        ],
    });
    server = new FakeFileServer(device);
    vi.stubGlobal('WebSocket', server.WebSocket);
    ManagerClient.sockets.clear();
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // jsdom's blobs cannot be streamed: only the reading of the file is stood in for.
    vi.spyOn(FilePushHandler as any, 'getStreamReader').mockImplementation(async () => {
        const reader = new ReadableStream<Uint8Array>({
            start(stream) {
                stream.enqueue(new TextEncoder().encode('hello'));
                stream.close();
            },
        }).getReader();
        return { reader, result: await reader.read() };
    });
});

afterEach(async () => {
    modal.close();
    await settle();
    DragAndDropHandler['listeners'].clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('the file browser on a connection of its own', () => {
    it('opens it, and lists the start folder', async () => {
        await open();
        await listed();
        expect(server.sockets).toHaveLength(1);
        expect(server.openChannels()).toHaveLength(1);
    });
});

describe('the icon sizes and the connection', () => {
    beforeEach(openBesideDeviceList);

    it.each([
        ['which the device list has opened', connectDeviceList],
        ['of its own', async () => {}],
    ])(
        'give a dropped file and the upload button the new channel, once, on a new connection %s',
        async (_whose, connect) => {
            server.drop();
            await connect();
            openPicker();
            pick();
            await listed();
            expect(server.openChannels()).toHaveLength(1);
            expect(dropListeners()).toBe(1);

            dropFile('dropped.txt');
            await until(() => expect(server.uploads.map((u) => u.finished)).toEqual([true]));
            pickFile('picked.txt');
            await until(() => expect(server.uploads.map((u) => u.finished)).toEqual([true, true]));
            await settle();
            expect(server.uploads.map((u) => u.path)).toEqual([`${TMP}/dropped.txt`, `${TMP}/picked.txt`]);
            for (const upload of server.uploads) expect(upload.on).toBe(server.fileChannels.at(-1));
            expect(asks()).toBe(false);
        },
    );

    it('leave one channel and one drop listener, however often they are chosen', async () => {
        for (let i = 0; i < 3; i++) {
            openPicker();
            pick();
            await listed();
        }
        expect(server.openChannels()).toHaveLength(1);
        expect(dropListeners()).toBe(1);
        dropFile('dropped.txt');
        await until(() => expect(server.uploads.map((u) => u.finished)).toEqual([true]));
        await settle();
        expect(server.uploads).toHaveLength(1);
    });

    it('leave one channel when they are chosen again before the new connection is up', async () => {
        server.drop();
        for (let i = 0; i < 3; i++) {
            openPicker();
            pick();
        }
        await listed();
        await settle();
        expect(server.openChannels()).toHaveLength(1);
        expect(dropListeners()).toBe(1);
    });

    it('do not stop a running upload', async () => {
        server.holdUploadsAt = FilePushState.APPEND;
        dropFile('new.txt');
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        openPicker();
        expect(asks()).toBe(true);
        pick();
        await listed();
        expect(asks()).toBe(true);
        server.uploads[0]!.resume();
        await until(() => expect(asks()).toBe(false));
        expect(server.uploads.map((u) => u.finished)).toEqual([true]);
    });

    it('do not stop a running download', async () => {
        vi.stubGlobal(
            'URL',
            Object.assign(URL, {
                createObjectURL: () => 'blob:x',
                revokeObjectURL: () => {},
            }),
        );
        el(`[data-path="${TMP}/a.txt"] .list-files-action-download`).click();
        await until(() => expect(device.asked()).toEqual([`RECV ${TMP}/a.txt`]));
        const command = device.take('RECV', `${TMP}/a.txt`);
        openPicker();
        pick();
        await listed();
        expect(asks()).toBe(true);
        const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        command.data('x');
        command.done();
        command.close();
        await until(() => expect(save).toHaveBeenCalledTimes(1));
        expect(asks()).toBe(false);
    });
});

describe('an upload that fails', () => {
    beforeEach(openBesideDeviceList);

    it.each<[string, FilePushState, number]>([
        ['before the server has taken it', FilePushState.NEW, 1006],
        ['before its first bytes', FilePushState.START, 1006],
        ['half way', FilePushState.APPEND, 1006],
        ['while the device stores it', FilePushState.FINISH, 1006],
        ['half way, by a server that shuts down in good order', FilePushState.APPEND, 1000],
    ])('is not running any more, and says so, when the connection ends %s', async (_what, state, code) => {
        server.holdUploadsAt = state;
        dropFile('one.txt', 'two.txt');
        await until(() => expect(server.uploads.map((u) => u.isHeld())).toEqual([true, true]));
        expect(asks()).toBe(true);
        server.drop(code);
        await until(() => expect(footer()).toBe(`2 uploads failed: one.txt, two.txt: connection closed (${code})`));
        await until(() => expect(asks()).toBe(false));
    });

    it('is not running any more when the connection ends while it reads its file', async () => {
        let read = (): void => {};
        vi.spyOn(FilePushHandler as any, 'getStreamReader').mockImplementation(async () => {
            await new Promise<void>((done) => {
                read = done;
            });
            return {
                reader: {},
                result: { done: false, value: new Uint8Array(1) },
            };
        });
        dropFile('new.txt');
        await until(() => expect(server.uploads[0]?.path).toBe(`${TMP}/new.txt`));
        await settle(); // its answer has arrived: only the file is waited for
        server.drop();
        await settle();
        read();
        await until(() => expect(footer()).toBe('upload failed: new.txt: connection closed'));
        expect(asks()).toBe(false);
    });

    it('leaves the list on screen when the connection is gone', async () => {
        server.holdUploadsAt = FilePushState.APPEND;
        dropFile('new.txt');
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        server.drop();
        await until(() => expect(footer()).toContain('upload failed: new.txt'));
        const later = vi.spyOn(modal as any, 'loadDirectory');
        // The failed row goes after its 2 seconds, and asks for no new connection.
        await until(() => expect(modal['bodyEl'].textContent).not.toContain('new.txt'));
        expect(later).not.toHaveBeenCalled();
        expect(names()).toEqual(['apps', 'a.txt']);
        expect(server.sockets).toHaveLength(1);
    });

    it('says so in the footer when there is no connection, from a drop and from the button', async () => {
        server.drop();
        dropFile('new.txt');
        expect(footer()).toBe('upload failed: new.txt: not connected to the device');
        pickFile('other.txt');
        expect(footer()).toBe('2 uploads failed: new.txt, other.txt: not connected to the device');
        expect(asks()).toBe(false);
    });

    it('says so while the new connection is on its way, and never leaves the file to the browser', () => {
        server.drop();
        openPicker();
        pick();
        expect(dropFile('new.txt').defaultPrevented).toBe(true);
        expect(footer()).toBe('upload failed: new.txt: not connected to the device');
    });

    it('says why the server refused it', async () => {
        server.holdUploadsAt = FilePushState.START;
        dropFile('empty.txt');
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        server.uploads[0]!.refuse(FilePushResponseStatus.ERROR_INCORRECT_SIZE);
        await until(() => expect(footer()).toBe('upload failed: empty.txt: incorrect size'));
        expect(asks()).toBe(false);
    });

    it('says so when the file cannot be read', async () => {
        vi.spyOn(FilePushHandler as any, 'getStreamReader').mockRejectedValue(new Error('it could not be read'));
        dropFile('gone.txt');
        await until(() => expect(footer()).toBe('upload failed: gone.txt: it could not be read'));
        expect(asks()).toBe(false);
    });
});

describe('a lost connection', () => {
    beforeEach(openBesideDeviceList);

    it('is made again by a click on a folder, which then opens', async () => {
        device.folders[`${TMP}/apps`] = [
            ['one.txt', FILE],
            ['two.txt', FILE],
        ];
        server.drop();
        el(`[data-path="${TMP}/apps"]`).click();
        expect(message()).toBe('loading...');
        await listed();
        expect(names()).toEqual(['one.txt', 'two.txt']);
        expect(server.openChannels()).toHaveLength(1);
        expect(dropListeners()).toBe(1);
    });

    it.each([
        ['a click on a folder', () => el(`[data-path="${TMP}/apps"]`).click(), 'apps'],
        [
            'ok in the icon sizes',
            () => {
                openPicker();
                pick();
            },
            'tmp',
        ],
    ])('is not waited for without end after %s when the server is down', async (_what, open, folder) => {
        server.down = true;
        server.drop();
        open();
        await until(() => expect(message()).toBe('could not open this folder: could not reach the server'));
        expect(el('.list-files-breadcrumb-current').textContent).toBe(folder);
        expect(footer()).toBe('');

        // The breadcrumbs try again, and find it once it is back.
        crumb('local').click();
        await until(() => expect(message()).toBe('could not open this folder: could not reach the server'));
        expect(server.sockets).toHaveLength(3);
        server.down = false;
        device.folders['/data/local'] = [
            ['tmp', DIR],
            ['x', DIR],
        ];
        // The folder that failed is the current one: its parent is the way on.
        device.folders['/data'] = [
            ['local', DIR],
            ['app', DIR],
        ];
        crumb('data').click();
        await listed();
        expect(names()).toEqual(['app', 'local']);
        expect(server.openChannels()).toHaveLength(1);
        expect(dropListeners()).toBe(1);
    });

    it('ends a folder that was loading, and says why', async () => {
        el(`[data-path="${TMP}/apps"]`).click();
        await until(() => expect(device.asked()).toEqual([`STAT ${TMP}/apps`]));
        server.drop();
        expect(message()).toBe('could not open this folder: connection closed (1006)');
    });

    it('ends a new channel that closes before it has opened', async () => {
        openPicker();
        modal['releaseConnection']();
        pick(); // on the device list's socket, which then goes before the channel is up
        server.drop();
        await settle();
        expect(message()).toBe('could not open this folder: could not reach the server');
        expect(modal['isConnected']()).toBe(false);
        crumb('local').click();
        device.folders['/data/local'] = [
            ['tmp', DIR],
            ['x', DIR],
        ];
        await listed();
        expect(names()).toEqual(['tmp', 'x']);
    });

    it('says why the channel could not be created', () => {
        server.drop();
        vi.spyOn(Multiplexer.prototype, 'createChannel').mockImplementation(() => {
            throw new Error('Incorrect socket state');
        });
        el(`[data-path="${TMP}/apps"]`).click();
        expect(message()).toBe('could not open this folder: Incorrect socket state');
    });

    it('fails a download with a message, and the list stays', async () => {
        const start = (): void => el(`[data-path="${TMP}/a.txt"] .list-files-action-download`).click();
        start();
        await until(() => expect(device.asked()).toEqual([`RECV ${TMP}/a.txt`]));
        server.drop();
        expect(footer()).toBe('download failed: a.txt: connection closed (1006)');
        expect(asks()).toBe(false);
        start();
        expect(footer()).toBe(
            '2 downloads failed: a.txt: connection closed (1006); a.txt: not connected to the device',
        );
        expect(asks()).toBe(false);
        expect(names()).toEqual(['apps', 'a.txt']);
    });
});

describe('closing the dialog', () => {
    it('makes no connection when it comes before the saved icon size is read', async () => {
        modal = new ListFilesModal('serial-1', 'Pixel', {});
        modal.close();
        await vi.dynamicImportSettled();
        await settle();
        expect(server.sockets).toEqual([]);
        expect(dropListeners()).toBe(0);
    });

    it('makes no new connection when a delete ends after it', async () => {
        await openBesideDeviceList();
        let answer = (): void => {};
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                await new Promise<void>((done) => {
                    answer = done;
                });
                return { ok: true, status: 200, json: async () => ({ success: true }) };
            }),
        );
        const deleting = modal['deleteFiles']([`${TMP}/a.txt`]);
        modal.close();
        answer();
        await deleting;
        await settle();
        expect(server.openChannels()).toEqual([]);
        expect(dropListeners()).toBe(0);
    });

    it('releases the channel, the drop listener and a running upload, and leaves the device list its socket', async () => {
        await openBesideDeviceList();
        server.holdUploadsAt = FilePushState.APPEND;
        dropFile('new.txt');
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        openPicker();
        pick();
        await listed();
        modal.close();
        await settle();
        expect(server.openChannels()).toEqual([]);
        expect(dropListeners()).toBe(0);
        expect(server.sockets.map((s) => s.readyState)).toEqual([1]);
        expect(modal['hasActiveTransfers']()).toBe(false);
    });

    it('releases them, and a socket of its own, while the connection is still on its way', async () => {
        await open();
        modal.close();
        // Let go of, not lost: it does not say that the folder failed.
        expect(message()).toBe('loading...');
        await settle();
        expect(server.sockets.map((s) => s.readyState)).toEqual([3]);
        expect(server.openChannels()).toEqual([]);
        expect(dropListeners()).toBe(0);
    });

    it('releases them while its channel on the device list’s socket is still on its way', async () => {
        await connectDeviceList();
        const waiting = open();
        await until(() => expect(modal['fsChannel']).toBeDefined());
        modal.close();
        await waiting;
        await settle();
        expect(server.openChannels()).toEqual([]);
        expect(dropListeners()).toBe(0);
    });
});
