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

describe('the folder an upload goes to', () => {
    const B = `${TMP}/apps`;
    const openB = (): void => el(`[data-path="${B}"]`).click();
    const crumb = (name: string): void =>
        [...modal['dialog'].querySelectorAll<HTMLElement>('.list-files-breadcrumb-segment')]
            .find((e) => e.textContent === name)!
            .click();
    const paths = (): string[] => server.uploads.map((u) => u.path);
    const started = (count: number): Promise<void> => until(() => expect(paths().filter(Boolean)).toHaveLength(count));
    const shown = async (folder: string, items: number): Promise<void> => {
        await until(() => {
            device.answer();
            expect(modal['currentPath']).toBe(folder);
            expect(modal['placeholder']).toBeUndefined();
        });
        expect(modal['filteredEntries']).toHaveLength(items);
    };
    const pickFile = (name: string): void => {
        const input = el<HTMLInputElement>('input[type="file"]');
        Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hello'], name)] });
        input.dispatchEvent(new Event('change'));
    };

    beforeEach(() => {
        device.folders[B] = [['b.txt', FILE]];
    });

    it('is the one being opened, also before its list is there', async () => {
        openB();
        dropFile('new.txt');
        await started(1);
        expect(paths()).toEqual([`${B}/new.txt`]);
    });

    it('stays the one it was dropped on when another is opened before the server is ready', async () => {
        server.holdUploadsAt = FilePushState.NEW;
        dropFile('one.txt', 'two.txt');
        await until(() => expect(server.uploads.filter((u) => u.isHeld())).toHaveLength(2));
        openB();
        await shown(B, 1);
        for (const upload of server.uploads) upload.resume();
        await started(2);
        expect(paths()).toEqual([`${TMP}/one.txt`, `${TMP}/two.txt`]);
    });

    it('is the same for all files of one drop', async () => {
        openB();
        dropFile('one.txt', 'two.txt', 'three.txt');
        await started(3);
        expect(paths()).toEqual([`${B}/one.txt`, `${B}/two.txt`, `${B}/three.txt`]);
    });

    it('does not change when it then fails to open', async () => {
        server.holdUploadsAt = FilePushState.NEW;
        openB();
        dropFile('new.txt');
        await until(() => expect(device.asked()).toEqual([`STAT ${B}`]));
        device.take('STAT', B).fail('Permission denied');
        await until(() => expect(el('.list-files-loading.failed')?.textContent).toContain('Permission denied'));
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        server.uploads[0]!.resume();
        await started(1);
        expect(paths()).toEqual([`${B}/new.txt`]);
    });

    it('is the one on screen when the files are picked, not when the picker was opened', async () => {
        el('.lf-upload-btn').click();
        openB();
        await shown(B, 1);
        pickFile('new.txt');
        await started(1);
        expect(paths()).toEqual([`${B}/new.txt`]);
    });

    it('has the row of the upload, and no other folder has', async () => {
        server.holdUploadsAt = FilePushState.APPEND;
        openB();
        dropFile('new.txt');
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        await shown(B, 1);
        expect(uploadRows()).toEqual(['new.txt: begins...']);
        // It is no file of the folder yet: not to be selected, counted or deleted.
        el('.list-files-header-check').click();
        expect(footer()).toBe('1 selected / 1 items');
        expect(el('[id^="upload-"]').classList.contains('selected')).toBe(false);
        crumb('tmp');
        await shown(TMP, 2);
        expect(uploadRows()).toEqual([]);
        expect(asks()).toBe(true);
        openB();
        await shown(B, 1);
        expect(uploadRows()).toEqual(['new.txt: begins...']);
    });

    it('is read again when the upload is done, and another one is left alone', async () => {
        server.holdUploadsAt = FilePushState.APPEND;
        dropFile('new.txt');
        await until(() => expect(server.uploads[0]?.isHeld()).toBe(true));
        openB();
        await shown(B, 1);
        el(`[data-path="${B}/b.txt"] .list-files-row-check`).click();
        const reload = vi.spyOn(modal as any, 'reloadDirectory');
        vi.useFakeTimers();
        try {
            const done = { upload: 1000, pushId: 1, message: 'success!', progress: 100, error: false, finished: true };
            modal.onFilePushUpdate({ ...done, fileName: 'a', folder: TMP });
            vi.advanceTimersByTime(10_000);
            expect(reload).not.toHaveBeenCalled();
            expect(footer()).toBe('1 selected / 1 items');
            modal.onFilePushUpdate({ ...done, fileName: 'a', folder: TMP, error: true });
            vi.advanceTimersByTime(20_000);
            expect(reload).not.toHaveBeenCalled();
            modal.onFilePushUpdate({ ...done, fileName: 'b', folder: B });
            vi.advanceTimersByTime(10_000);
            expect(reload).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
