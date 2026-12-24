// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../../../testSupport/waitFor';
import { ListFilesModal } from '../ListFilesModal';

// A saved icon size sends the modal straight to the file browser.
vi.mock('../../../client/SettingsService', () => ({
    settingsService: {
        loadGlobal: async () => {},
        getGlobalCached: () => ({ iconSize: 24 }),
    },
}));

const FILE = 0o100644;
const DIR = 0o040755;
const A = '/data/local/tmp';
const B = `${A}/b`;
const C = `${A}/c`;

const u32 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const text = (s: string): number[] => [...new TextEncoder().encode(s)];
const reply = (code: string, body: number[]): MessageEvent =>
    new MessageEvent('message', { data: new Uint8Array([...text(code), ...body]).buffer });

/** The device's side of the FSLS channel. It answers only when told to, so a load can be caught half way. */
class SlowDevice extends EventTarget {
    readonly OPEN = 1;
    readonly CONNECTING = 0;
    readyState = 1;
    private readonly waiting: { cmd: string; path: string; channel: EventTarget }[] = [];

    constructor(readonly folders: Record<string, [string, number][]>) {
        super();
    }

    close(): void {}

    createChannel(payload: Uint8Array): EventTarget {
        const channel = Object.assign(new EventTarget(), { readyState: 1, OPEN: 1, CONNECTING: 0, close: () => {} });
        this.waiting.push({
            cmd: new TextDecoder().decode(payload.subarray(0, 4)),
            path: new TextDecoder().decode(payload.subarray(8)),
            channel,
        });
        return channel;
    }

    /** Send the listing of this folder: its STAT if that is still to come, then its entries and the close. */
    list(path: string): void {
        for (const cmd of ['STAT', 'LIST']) {
            const at = this.waiting.findIndex((w) => w.cmd === cmd && w.path === path);
            const asked = at < 0 ? undefined : this.waiting.splice(at, 1)[0];
            if (cmd === 'STAT') {
                asked?.channel.dispatchEvent(reply('STAT', [...u32(DIR), ...u32(0), ...u32(0)]));
                continue;
            }
            if (!asked) throw new Error(`no listing of ${path} was asked for`);
            for (const [name, mode] of this.folders[path] ?? []) {
                asked.channel.dispatchEvent(
                    reply('DENT', [...u32(mode), ...u32(1), ...u32(1), ...u32(text(name).length), ...text(name)]),
                );
            }
            asked.channel.dispatchEvent(new Event('close'));
        }
    }
}

let device: SlowDevice;
let modal: ListFilesModal;
/** The paths of every delete request the dialog sent. */
let deleted: string[][];

const el = <T extends HTMLElement>(selector: string): T => modal['dialog'].querySelector<T>(selector)!;
const selectAll = (): HTMLInputElement => el('.list-files-header-check');
const rowCheck = (path: string): HTMLInputElement => el(`[data-path="${path}"] .list-files-row-check`);
const openFolder = (path: string): void => el(`[data-path="${path}"]`).click();
const deleteButton = (): HTMLButtonElement => el('.lf-delete-btn');
const downloadButton = (): HTMLButtonElement => el('.lf-download-btn');
const filter = (value: string): void => {
    const input = el<HTMLInputElement>('.list-files-filter input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
};
/** Select all the way a user does, and also by the event alone, should the box take it when it must not. */
function trySelectAll(): void {
    selectAll().click();
    selectAll().checked = true;
    selectAll().dispatchEvent(new Event('change'));
}

beforeEach(async () => {
    deleted = [];
    device = new SlowDevice({
        [A]: [
            ['b', DIR],
            ['c', DIR],
            ['a.txt', FILE],
            ['keep.txt', FILE],
        ],
        [B]: [
            ['b1.txt', FILE],
            ['b2.txt', FILE],
        ],
        [C]: [['c1.txt', FILE]],
    });
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
    );
    vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init: RequestInit) => {
            deleted.push((JSON.parse(init.body as string) as { paths: string[] }).paths);
            return { ok: true, status: 200, json: async () => ({ success: true }) };
        }),
    );
    vi.spyOn(ListFilesModal.prototype as any, 'connectAndLoad').mockImplementation(function (this: any) {
        this.fsChannel = device;
        this.loadDirectory(this.currentPath);
    });
    modal = new ListFilesModal('serial-1', 'Pixel', {});
    await vi.dynamicImportSettled();
    for (let i = 0; i < 10 && !modal['bodyEl'].firstChild; i++) await Promise.resolve();
    device.list(A);
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('the file browser selects and deletes only files it shows', () => {
    it('selects nothing while a folder loads, and never deletes the folder it left', () => {
        openFolder(B);
        trySelectAll();
        expect(deleteButton().disabled).toBe(true);
        device.list(B);

        rowCheck(`${B}/b1.txt`).click();
        deleteButton().click();
        expect(deleted).toEqual([[`${B}/b1.txt`]]);
    });

    it('takes select all and the selection buttons out of use until the listing is in', () => {
        rowCheck(`${A}/a.txt`).click();
        expect([deleteButton().disabled, downloadButton().disabled]).toEqual([false, false]);

        openFolder(B);
        expect(selectAll().disabled).toBe(true);
        expect(selectAll().indeterminate).toBe(false);
        expect([deleteButton().disabled, downloadButton().disabled]).toEqual([true, true]);
        modal['deleteSelected']();
        expect(deleted).toEqual([]);

        device.list(B);
        expect(selectAll().disabled).toBe(false);
        expect(selectAll().checked).toBe(false);
        selectAll().click();
        deleteButton().click();
        expect(deleted).toEqual([[`${B}/b1.txt`, `${B}/b2.txt`]]);
    });

    it('starts with nothing selected when the same folder is read again', () => {
        rowCheck(`${A}/a.txt`).click();
        modal['loadDirectory'](A);
        trySelectAll();
        device.list(A);
        expect(rowCheck(`${A}/a.txt`).checked).toBe(false);
        expect(deleteButton().disabled).toBe(true);
        modal['deleteSelected']();
        expect(deleted).toEqual([]);
    });

    it('starts with nothing selected after an upload has made it read the folder again', () => {
        vi.useFakeTimers();
        try {
            const push = { fileName: 'new.txt', progress: 100, error: false, message: 'done', finished: true };
            modal.onFilePushUpdate(push as Parameters<ListFilesModal['onFilePushUpdate']>[0]);
            vi.advanceTimersByTime(500);
        } finally {
            vi.useRealTimers();
        }
        trySelectAll();
        device.list(A);
        modal['deleteSelected']();
        expect(deleted).toEqual([]);
    });

    it('drops the selection with its folder when an older listing arrives late', () => {
        openFolder(B);
        modal['loadDirectory'](C);
        device.list(C);
        rowCheck(`${C}/c1.txt`).click();
        device.list(B); // overtaken, and now shown
        expect(el(`[data-path="${B}/b1.txt"]`)).not.toBeNull();
        expect(deleteButton().disabled).toBe(true);

        rowCheck(`${B}/b2.txt`).click();
        deleteButton().click();
        expect(deleted).toEqual([[`${B}/b2.txt`]]);
    });

    it('keeps a folder opened during a delete clear of the delete before it', async () => {
        rowCheck(`${A}/a.txt`).click();
        deleteButton().click(); // sent; its answer, and the reload after it, are still to come
        openFolder(B);
        trySelectAll();
        await waitFor(() => expect(device['waiting'].filter((w) => w.path === A)).toHaveLength(1));
        trySelectAll();
        device.list(A);
        device.list(B);
        rowCheck(`${B}/b1.txt`).click();
        deleteButton().click();
        expect(deleted).toEqual([[`${A}/a.txt`], [`${B}/b1.txt`]]);
    });

    it('leaves out a selected file the filter hides, in the count and in the delete', () => {
        rowCheck(`${A}/keep.txt`).click();
        filter('a.txt');
        expect(deleteButton().disabled).toBe(true);
        expect(selectAll().checked).toBe(false);
        rowCheck(`${A}/a.txt`).click();
        expect(el('.lf-footer-info').textContent).toBe('1 selected / 1 items');
        deleteButton().click();
        expect(confirm).toHaveBeenLastCalledWith('delete 1 item?');
        expect(deleted).toEqual([[`${A}/a.txt`]]);
    });

    it('selects again what the filter had hidden once it is shown', () => {
        rowCheck(`${A}/keep.txt`).click();
        filter('a.txt');
        filter('');
        deleteButton().click();
        expect(deleted).toEqual([[`${A}/keep.txt`]]);
    });

    it('selects nothing when the filter or a sort is used while a folder loads', () => {
        openFolder(B);
        filter('b');
        el('.list-files-header-name').click();
        trySelectAll();
        device.list(B);
        modal['deleteSelected']();
        expect(deleted).toEqual([]);
    });
});
