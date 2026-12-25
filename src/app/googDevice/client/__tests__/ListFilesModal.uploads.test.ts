// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIR, FakeFileDevice, FILE } from '../../../../testSupport/fakeFileDevice';
import { FakeFileServer, type FakeUpload } from '../../../../testSupport/fakeFileServer';
import { waitFor } from '../../../../testSupport/waitFor';
import { ManagerClient } from '../../../client/ManagerClient';
import { FilePushState } from '../../../controlMessage/CommandControlMessage';
import { DragAndDropHandler } from '../../DragAndDropHandler';
import FilePushHandler from '../../filePush/FilePushHandler';
import { ListFilesModal } from '../ListFilesModal';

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
/** The rows of uploads on their way. */
const uploadRows = (): (string | null)[] =>
    [...modal['dialog'].querySelectorAll('[id^="upload-"] .list-files-row-name')].map((e) => e.textContent);
const dropFile = (...names: string[]): void => {
    const files = names.map((name) => new File(['hello'], name));
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { files } });
    modal['bodyEl'].dispatchEvent(event);
};
/** Whether \u00d7 asks before it closes the dialog. */
const asks = (): boolean => {
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    modal['confirmClose']();
    return ask.mock.calls.length > 0;
};
/** Whether the server still has the upload's channel, and with it the temporary file. */
const isOpen = (upload: FakeUpload | undefined): boolean => upload?.['channel'].readyState === 1;
/** The file's pieces, and then its end or, given a reason, the failure to read on. */
const reading = (pieces: number, failure?: string): void => {
    vi.spyOn(FilePushHandler as any, 'getStreamReader').mockImplementation(async () => {
        let left = pieces;
        const read = async (): Promise<{ done: boolean; value?: Uint8Array }> => {
            if (left-- > 0) return { done: false, value: new TextEncoder().encode('hello') };
            if (failure !== undefined) throw new Error(failure);
            return { done: true };
        };
        return { reader: { read }, result: await read() };
    });
};

beforeEach(async () => {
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
    reading(1);
    modal = new ListFilesModal('serial-1', 'Pixel', {});
    await vi.dynamicImportSettled();
    await until(() => {
        device.answer();
        expect(footer()).toBe('2 items');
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

describe('two uploads of one name at the same time', () => {
    beforeEach(async () => {
        server.holdUploadsAt = FilePushState.APPEND;
        dropFile('new.txt', 'new.txt');
        await until(() => expect(server.uploads.filter((u) => u.isHeld())).toHaveLength(2));
    });

    it('have a row each', () => {
        expect(uploadRows()).toEqual(['new.txt: begins...', 'new.txt: begins...']);
    });

    it('both count as running until the second one is done too', async () => {
        const [first, second] = server.uploads;
        first!.resume();
        await until(() => expect(first!.finished).toBe(true));
        await settle();
        expect(asks()).toBe(true);
        second!.resume();
        await until(() => expect(asks()).toBe(false));
        expect(second!.finished).toBe(true);
    });

    it('do not end each other when one fails', async () => {
        server.uploads[0]!.refuse(-2);
        await until(() => expect(footer()).toBe('upload failed: new.txt: no space'));
        expect(asks()).toBe(true);
        server.uploads[1]!.resume();
        await until(() => expect(asks()).toBe(false));
        expect(server.uploads[1]!.finished).toBe(true);
    });
});

describe('an upload whose file can no longer be read', () => {
    it.each([
        ['from the start', 0],
        ['after its first piece', 1],
    ])('lets go of its channel on the server, %s', async (_when, pieces) => {
        reading(pieces, 'the file is gone');
        dropFile('gone.txt');
        await until(() => expect(footer()).toBe('upload failed: gone.txt: the file is gone'));
        await settle();
        expect(server.uploads[0]!.path).toBe(`${TMP}/gone.txt`);
        expect(isOpen(server.uploads[0])).toBe(false);
        expect(server.uploads[0]!.finished).toBe(false);
        expect(asks()).toBe(false);
    });

    it('takes neither the connection nor another upload with it', async () => {
        server.holdUploadsAt = FilePushState.APPEND;
        dropFile('good.txt');
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        reading(0, 'the file is gone');
        dropFile('gone.txt');
        await until(() => expect(footer()).toBe('upload failed: gone.txt: the file is gone'));
        await settle();
        expect(server.uploads.map(isOpen)).toEqual([true, false]);
        expect(server.openChannels()).toHaveLength(1);
        server.uploads[0]!.resume();
        await until(() => expect(server.uploads[0]!.finished).toBe(true));
    });
});
