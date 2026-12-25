// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListFilesModal } from '../ListFilesModal';

// A saved icon size sends the modal straight to the file browser.
vi.mock('../../../client/SettingsService', () => ({
    settingsService: {
        loadGlobal: async () => {},
        patchGlobal: async () => {},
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

    /** The commands not answered yet, oldest first, as `STAT /path`. */
    asked(): string[] {
        return this.waiting.map((w) => `${w.cmd} ${w.path}`);
    }

    /** Say that this path is a folder. */
    stat(path: string): void {
        this.take('STAT', path)?.dispatchEvent(reply('STAT', [...u32(DIR), ...u32(0), ...u32(0)]));
    }

    /** Take the oldest LIST of this folder, to send its entries and its close one by one. */
    listing(path: string): { send: (name: string, mode: number, size?: number) => void; end: () => void } {
        const channel = this.take('LIST', path);
        if (!channel) throw new Error(`no listing of ${path} was asked for`);
        return {
            send: (name, mode, size = 1) =>
                channel.dispatchEvent(
                    reply('DENT', [...u32(mode), ...u32(size), ...u32(1), ...u32(text(name).length), ...text(name)]),
                ),
            // As the server ends one: an ordinary close, with no DONE.
            end: () => channel.dispatchEvent(new CloseEvent('close', { code: 1000 })),
        };
    }

    /** Send the listing of this folder: its STAT if that is still to come, then its entries and the close. */
    list(path: string): void {
        this.stat(path);
        const listing = this.listing(path);
        for (const [name, mode] of this.folders[path] ?? []) listing.send(name, mode);
        listing.end();
    }

    private take(cmd: string, path: string): EventTarget | undefined {
        const at = this.waiting.findIndex((w) => w.cmd === cmd && w.path === path);
        return at < 0 ? undefined : this.waiting.splice(at, 1)[0]?.channel;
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
const footer = (): string | null => el('.lf-footer-info').textContent;
const rowPaths = (): (string | undefined)[] =>
    [...modal['dialog'].querySelectorAll<HTMLElement>('.list-files-row')].map((r) => r.dataset['path']);
const openPicker = (): void => el('button[title="icon size preference"]').click();
const pickerOk = (): void => el('.list-files-size-picker-controls button').click();
/** An upload to this folder has ended, and the reload it asks for has started. */
function uploadEnds(folder: string): void {
    vi.useFakeTimers();
    try {
        const push = { fileName: 'new.txt', folder, progress: 100, error: false, message: 'done', finished: true };
        modal.onFilePushUpdate(push as Parameters<ListFilesModal['onFilePushUpdate']>[0]);
        vi.advanceTimersByTime(500);
    } finally {
        vi.useRealTimers();
    }
}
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
        this.reloadDirectory(); // as the real one does once its channel is open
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
        uploadEnds(A);
        trySelectAll();
        device.list(A);
        modal['deleteSelected']();
        expect(deleted).toEqual([]);
    });

    it('keeps the listing and its selection when an older listing arrives late', () => {
        openFolder(B);
        device.stat(B);
        modal['loadDirectory'](C);
        device.list(C);
        rowCheck(`${C}/c1.txt`).click();
        device.list(B); // overtaken: nothing of it is shown
        expect(rowPaths()).toEqual([`${C}/c1.txt`]);
        expect(footer()).toBe('1 selected / 1 items');
        deleteButton().click();
        expect(deleted).toEqual([[`${C}/c1.txt`]]);
    });

    it('does not even ask for the listing of a folder a later one has overtaken', () => {
        openFolder(B);
        modal['loadDirectory'](C);
        device.stat(B);
        expect(device.asked()).toEqual([`STAT ${C}`]);
        device.list(C);
        expect(rowPaths()).toEqual([`${C}/c1.txt`]);
    });

    it('never shows a row of one folder in another when two listings arrive together', () => {
        openFolder(B);
        device.stat(B);
        modal['loadDirectory'](C);
        device.stat(C);
        const older = device.listing(B);
        const newer = device.listing(C);
        older.send('same.txt', FILE, 777);
        older.send('only-in-b.txt', FILE);
        newer.send('same.txt', FILE, 5);
        newer.end();
        older.end();
        expect(rowPaths()).toEqual([`${C}/same.txt`]);
        expect(el('.list-files-row-size').textContent).toBe('5 B');
        expect(footer()).toBe('1 items');
    });

    it('lists each file once when one folder is read twice at the same time', () => {
        modal['loadDirectory'](A);
        modal['loadDirectory'](A);
        device.stat(A);
        device.stat(A);
        const listings = device.asked().map(() => device.listing(A));
        for (const [name, mode] of device.folders[A]!) for (const l of listings) l.send(name, mode);
        for (const l of listings) l.end();
        expect(rowPaths()).toEqual([B, C, `${A}/a.txt`, `${A}/keep.txt`]);
        rowCheck(`${A}/a.txt`).click();
        deleteButton().click();
        expect(deleted).toEqual([[`${A}/a.txt`]]);
    });

    it('goes on to the folder being opened when an upload ends meanwhile', () => {
        openFolder(B);
        uploadEnds(B);
        expect(device.asked()).toEqual([`STAT ${B}`, `STAT ${B}`]);
        device.stat(B);
        device.list(B);
        expect(rowPaths()).toEqual([`${B}/b1.txt`, `${B}/b2.txt`]);
    });

    it('keeps a folder opened during a delete clear of the delete before it', async () => {
        rowCheck(`${A}/a.txt`).click();
        deleteButton().click(); // sent; its answer, and the reload after it, are still to come
        openFolder(B);
        trySelectAll();
        // The folder on its way is left alone: nothing was deleted there.
        await new Promise((done) => setTimeout(done, 0));
        expect(device.asked()).toEqual([`STAT ${B}`]);
        trySelectAll();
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

describe('the icon size picker, which takes the place of the list', () => {
    /** Nothing is selected, nothing can be, and nothing says otherwise. */
    function expectNothingToActOn(): void {
        expect([deleteButton().disabled, downloadButton().disabled]).toEqual([true, true]);
        expect(footer()).toBe('');
        deleteButton().click();
        modal['deleteSelected']();
        expect(confirm).not.toHaveBeenCalled();
        expect(deleted).toEqual([]);
    }

    it('takes the selection with it, and brings back a list that works', () => {
        rowCheck(`${A}/a.txt`).click();
        rowCheck(`${A}/keep.txt`).click();
        openPicker();
        expectNothingToActOn();

        pickerOk();
        device.list(A);
        expect(rowPaths()).toEqual([B, C, `${A}/a.txt`, `${A}/keep.txt`]);
        expect(footer()).toBe('4 items');
        expect(selectAll().disabled).toBe(false);
        rowCheck(`${A}/keep.txt`).click();
        deleteButton().click();
        expect(deleted).toEqual([[`${A}/keep.txt`]]);
    });

    it('leaves nothing to select or delete while the connection is still to come back', () => {
        vi.mocked(ListFilesModal.prototype as any).connectAndLoad.mockRestore();
        /** A socket that never connects. */
        class DeadSocket extends EventTarget {
            readyState = 0;
            CONNECTING = 0;
            OPEN = 1;
            binaryType = '';
            send(): void {}
            close(): void {}
        }
        vi.stubGlobal('WebSocket', DeadSocket);
        device.readyState = 3;
        modal['fsChannel'] = undefined; // lost
        rowCheck(`${A}/a.txt`).click();
        openPicker();
        pickerOk();
        expect(modal['bodyEl'].textContent).toContain('loading...');
        trySelectAll();
        expect(selectAll().disabled).toBe(true);
        expectNothingToActOn();
    });

    it('is not disturbed by a listing or a reload that comes in under it', () => {
        openFolder(B);
        device.stat(B);
        openPicker();
        device.list(B);
        expectNothingToActOn();
        uploadEnds(B);
        expect(device.asked()).toEqual([]);
        expectNothingToActOn();
        expect(el('.list-files-size-picker')).not.toBeNull();

        // The folder that was being opened, not the one before it.
        pickerOk();
        device.list(B);
        expect(rowPaths()).toEqual([`${B}/b1.txt`, `${B}/b2.txt`]);
    });
});

describe('the footer and the select-all box say what is true', () => {
    it('counts nothing while a folder loads, also when the filter is used meanwhile', () => {
        rowCheck(`${A}/a.txt`).click();
        expect(footer()).toBe('1 selected / 4 items');
        openFolder(B);
        expect(footer()).toBe('');
        filter('b');
        expect(footer()).toBe('');
        filter('');
        device.list(B);
        expect(footer()).toBe('2 items');
    });

    it.each([
        ['over a filter that hides everything', () => filter('zzz')],
        [
            'over an empty folder',
            () => {
                device.folders[B] = [];
                openFolder(B);
                device.list(B);
            },
        ],
    ])('takes select all out of use %s', (_what, empty) => {
        empty();
        expect(selectAll().disabled).toBe(true);
        trySelectAll();
        expect([selectAll().checked, selectAll().indeterminate]).toEqual([false, false]);
    });

    it('unticks only what is shown', () => {
        rowCheck(`${A}/keep.txt`).click();
        filter('a.txt');
        selectAll().click();
        selectAll().click();
        expect(footer()).toBe('1 items');
        filter('');
        expect(rowCheck(`${A}/keep.txt`).checked).toBe(true);
        expect(rowCheck(`${A}/a.txt`).checked).toBe(false);
        expect(selectAll().indeterminate).toBe(true);
        deleteButton().click();
        expect(deleted).toEqual([[`${A}/keep.txt`]]);
    });

    it('unticks select all when the filter hides everything', () => {
        selectAll().click();
        expect(selectAll().checked).toBe(true);
        filter('zzz');
        expect(modal['bodyEl'].textContent).toContain('no matching files');
        expect([selectAll().checked, selectAll().indeterminate]).toEqual([false, false]);
        filter('');
        expect(selectAll().checked).toBe(true);
    });

    describe('after a delete that did not work', () => {
        const refuse = (error: string): void => {
            vi.stubGlobal(
                'fetch',
                vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error }) })),
            );
        };

        beforeEach(() => {
            vi.useFakeTimers();
            vi.spyOn(console, 'error').mockImplementation(() => {});
        });
        afterEach(() => {
            vi.useRealTimers();
        });

        it('keeps the reason for its 10 seconds, through the reload, then counts again', async () => {
            refuse('read-only file system');
            await modal['deleteFiles']([`${A}/a.txt`]);
            device.list(A);
            expect(footer()).toBe('delete failed: read-only file system');
            vi.advanceTimersByTime(9_999);
            expect(footer()).toBe('delete failed: read-only file system');
            vi.advanceTimersByTime(1);
            expect(footer()).toBe('4 items');
        });

        it('keeps the reason of a request that never got an answer the same way', async () => {
            vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));
            await modal['deleteFiles']([`${A}/a.txt`]);
            device.list(A);
            expect(footer()).toBe('no answer from the server; the device may still be deleting');
        });

        it('gives a second reason its own 10 seconds, whatever is left of the first', async () => {
            refuse('first');
            await modal['deleteFiles']([`${A}/a.txt`]);
            device.list(A);
            vi.advanceTimersByTime(6_000);
            refuse('second');
            await modal['deleteFiles']([`${A}/a.txt`]);
            device.list(A);
            vi.advanceTimersByTime(9_999);
            expect(footer()).toBe('delete failed: second');
            vi.advanceTimersByTime(1);
            expect(footer()).toBe('4 items');
        });
    });
});

describe('names that start or end with a space', () => {
    it('are shown, deleted and downloaded as they are, beside the same name without the space', () => {
        device.folders[A] = [
            ['a.txt', FILE],
            ['a.txt ', FILE],
            [' a.txt', FILE],
            ['dir ', DIR],
        ];
        modal['loadDirectory'](A);
        device.list(A);
        rowCheck(`${A}/a.txt `).click();
        rowCheck(`${A}/ a.txt`).click();
        deleteButton().click();
        expect([...deleted[0]!].sort()).toEqual([`${A}/ a.txt`, `${A}/a.txt `]);

        el(`[data-path="${A}/a.txt "] .list-files-action-download`).click();
        expect(device.asked()).toEqual([`RECV ${A}/a.txt `]);
        openFolder(`${A}/dir `);
        expect(device.asked()).toContain(`STAT ${A}/dir `);
    });
});

describe('a delete that takes its time', () => {
    let answer: (status: number, body: unknown) => Promise<void>;

    beforeEach(() => {
        vi.stubGlobal(
            'fetch',
            vi.fn(
                () =>
                    new Promise((resolve) => {
                        answer = async (status, body) => {
                            resolve({ ok: status < 400, status, json: async () => body });
                            for (let i = 0; i < 10; i++) await Promise.resolve();
                        };
                    }),
            ),
        );
        rowCheck(`${A}/a.txt`).click();
        rowCheck(`${A}/keep.txt`).click();
        vi.useFakeTimers();
        deleteButton().click();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('is said to be running for as long as it is', async () => {
        const RUNNING = 'deleting 2 items on the device...';
        expect(footer()).toBe(`2 selected / 4 items \u00b7 ${RUNNING}`);
        vi.advanceTimersByTime(60 * 60_000);
        expect(footer()).toBe(`2 selected / 4 items \u00b7 ${RUNNING}`);
        // Also while another folder loads, and with its list there.
        openFolder(B);
        expect(footer()).toBe(RUNNING);
        device.list(B);
        expect(footer()).toBe(`2 items \u00b7 ${RUNNING}`);
        await answer(200, { success: true });
        expect(footer()).toBe('2 items');
    });

    it('leaves the ticks and the filter of another folder alone when it ends', async () => {
        openFolder(B);
        device.list(B);
        filter('b1');
        rowCheck(`${B}/b1.txt`).click();
        await answer(200, { success: true });
        expect(device.asked()).toEqual([]);
        expect(footer()).toBe('1 selected / 1 items');
        expect(rowPaths()).toEqual([`${B}/b1.txt`]);
    });

    it('is still said to be running beside a message, and after it', async () => {
        const RUNNING = 'deleting 2 items on the device...';
        modal.onError('no space', 'x.bin');
        expect(footer()).toBe(`upload failed: x.bin: no space \u00b7 ${RUNNING}`);
        openFolder(B);
        expect(footer()).toBe(`upload failed: x.bin: no space \u00b7 ${RUNNING}`);
        await answer(200, { success: true });
        expect(footer()).toBe('upload failed: x.bin: no space');
        device.list(B);
        vi.advanceTimersByTime(10_000);
        expect(footer()).toBe('2 items');
    });

    it('has its folder read again if that is the one still open, also when it failed', async () => {
        await answer(207, { success: false, errors: [{ path: `${A}/a.txt`, error: 'no' }] });
        expect(device.asked()).toEqual([`STAT ${A}`]);
        device.list(A);
        expect(footer()).toBe(`delete failed: ${A}/a.txt: no`);
    });
});

describe('a folder opened inside one that is being deleted', () => {
    const DEEP = `${B}/deep`;
    const NEXT = `${A}/bc`; // not in b, though its name begins like it
    let done: () => Promise<void>;

    beforeEach(() => {
        device.folders[DEEP] = [['d.txt', FILE]];
        device.folders[NEXT] = [['n.txt', FILE]];
        vi.stubGlobal(
            'fetch',
            vi.fn(
                () =>
                    new Promise((resolve) => {
                        done = async () => {
                            resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
                            for (let i = 0; i < 10; i++) await Promise.resolve();
                        };
                    }),
            ),
        );
        rowCheck(B).click();
        deleteButton().click();
    });

    it.each([
        ['that folder itself', B],
        ['one further down', DEEP],
    ])('is read again when the delete ends: %s', async (_which, open) => {
        modal['loadDirectory'](open);
        device.list(open);
        await done();
        expect(device.asked()).toEqual([`STAT ${open}`]);
        expect(rowPaths()).toEqual([]);
    });

    it('is not taken for one that only begins with the same letters', async () => {
        modal['loadDirectory'](NEXT);
        device.list(NEXT);
        rowCheck(`${NEXT}/n.txt`).click();
        await done();
        expect(device.asked()).toEqual([]);
        expect(footer()).toBe('1 selected / 1 items');
    });
});
