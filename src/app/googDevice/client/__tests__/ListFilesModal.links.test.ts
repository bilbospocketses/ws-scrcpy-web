// @vitest-environment jsdom

import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DeviceCommand, DIR, FakeFileDevice, FILE, LINK } from '../../../../testSupport/fakeFileDevice';
import { ListFilesModal } from '../ListFilesModal';

// A saved icon size sends the modal straight to the file browser.
vi.mock('../../../client/SettingsService', () => ({
    settingsService: {
        loadGlobal: async () => {},
        getGlobalCached: () => ({ iconSize: 24 }),
    },
}));

const TMP = '/data/local/tmp';

let device: FakeFileDevice;
let modal: ListFilesModal;
/** The paths of every delete request the dialog sent. */
let deleted: string[][];

const el = <T extends HTMLElement>(selector: string): T => modal['dialog'].querySelector<T>(selector)!;
const row = (name: string): HTMLElement => el(`[data-path="${TMP}/${name}"]`);
const names = (): (string | null)[] =>
    [...modal['dialog'].querySelectorAll('.list-files-row-name')].map((e) => e.textContent);
const note = (): string | null | undefined => el('.list-files-partial')?.textContent;
const download = (name: string): HTMLButtonElement | null => row(name).querySelector('.list-files-action-download');

/** Let the device answer the start folder with whatever this sends. */
function listing(send: (list: DeviceCommand) => void): void {
    const stat = device.take('STAT', TMP);
    stat.stat(DIR);
    stat.close();
    const list = device.take('LIST', TMP);
    send(list);
    list.close();
}
const withLinks = (list: DeviceCommand): void => {
    list.link('sdcard', DIR);
    list.link('notes.txt', FILE, 2048);
    list.entry('broken', LINK);
    list.entry('plain.txt', FILE);
};

beforeEach(async () => {
    deleted = [];
    device = new FakeFileDevice({});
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
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('links in the file browser', () => {
    it('keep their mark, whatever they lead to, and a link to a folder is among the folders', () => {
        listing(withLinks);
        expect(names()).toEqual(['sdcard', 'broken', 'notes.txt', 'plain.txt']);
        const marked = names().filter((n) => row(n!).querySelector('.file-icon-symlink'));
        expect(marked).toEqual(['sdcard', 'broken', 'notes.txt']);
        expect(row('sdcard').querySelector('.file-icon-folder')).not.toBeNull();
        expect(row('notes.txt').querySelector('.list-files-row-size')?.textContent).toBe('2.0 KB');
    });

    it('to a folder open it, under the name of the link, and uploads go there', () => {
        listing(withLinks);
        row('sdcard').click();
        expect(device.asked()).toEqual([`STAT ${TMP}/sdcard`]);
        device.folders[`${TMP}/sdcard`] = [['DCIM', DIR]];
        device.list(`${TMP}/sdcard`);
        expect(names()).toEqual(['DCIM']);
        expect(el('.list-files-breadcrumb-current').textContent).toBe('sdcard');
        expect(modal.getPath()).toBe(`${TMP}/sdcard`);
    });

    it('to a file download it, under the name of the link; a broken one offers no download', () => {
        listing(withLinks);
        download('notes.txt')!.click();
        expect(device.asked()).toEqual([`RECV ${TMP}/notes.txt`]);
        expect(download('sdcard')).toBeNull();
        expect(download('broken')).toBeNull();
    });

    it('do nothing on a click when they are broken', () => {
        listing(withLinks);
        row('broken').click();
        expect(device.asked()).toEqual([]);
    });

    it.each(['sdcard', 'notes.txt', 'broken'])('are deleted themselves, never what they lead to: %s', (name) => {
        listing(withLinks);
        row(name).querySelector<HTMLElement>('.list-files-row-check')!.click();
        el('.lf-delete-btn').click();
        // No slash at the end, through which `rm` would follow it.
        expect(deleted).toEqual([[`${TMP}/${name}`]]);
    });

    it('from an older server, which does not say where they lead, are shown as before', () => {
        listing((list) => list.entry('sdcard', LINK));
        expect(row('sdcard').querySelector('.file-icon-symlink')).not.toBeNull();
        row('sdcard').click();
        expect(device.asked()).toEqual([]);
    });
});

describe('a folder of which some could not be read', () => {
    const REASON = 'ls: /init: Permission denied (+2 more)';
    const partly = (list: DeviceCommand): void => {
        list.entry('b', FILE);
        list.entry('a', DIR);
        list.part(REASON);
    };

    it('shows what there is, and says so above it, whatever is sorted or filtered', () => {
        listing(partly);
        expect(names()).toEqual(['a', 'b']);
        expect(note()).toBe(`some of this folder could not be read: ${REASON}`);
        expect(el('.list-files-rows').firstElementChild?.className).toBe('list-files-partial');
        expect(el('.lf-footer-info').textContent).toBe('2 items');
        el('.list-files-header-size').click();
        expect(note()).toContain(REASON);
        const filter = el<HTMLInputElement>('.list-files-filter input');
        filter.value = 'zzz';
        filter.dispatchEvent(new Event('input'));
        expect(note()).toContain(REASON);
        expect(modal['dialog'].querySelectorAll('.list-files-partial')).toHaveLength(1);
    });

    it('is not called empty when every name in it is one of those', () => {
        listing((list) => {
            list.entry('.', DIR);
            list.part(REASON);
        });
        expect(note()).toContain(REASON);
        expect(el('.list-files-rows').textContent).not.toContain('empty directory');
    });

    it('selects and deletes only the names it shows', () => {
        listing(partly);
        el('.list-files-header-check').click();
        el('.lf-delete-btn').click();
        expect(deleted).toEqual([[`${TMP}/a`, `${TMP}/b`]]);
    });

    it('says it as text, and no more once the next folder is on its way', () => {
        listing((list) => {
            list.entry('a', DIR);
            list.part('<img src=x>');
        });
        expect(el('.list-files-partial img')).toBeNull();
        expect(note()).toContain('<img src=x>');
        row('a').click();
        expect(note()).toBeUndefined();
        device.list(`${TMP}/a`);
        expect(note()).toBeUndefined();
    });
});

describe('the size of the dialog', () => {
    it('does not follow the list, so that the second click of a double click still lands on it', () => {
        const css = fs.readFileSync(path.resolve('src', 'style', 'modal.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const frame = /dialog\.list-files-modal \.modal-frame\s*\{([^}]*)\}/.exec(css)?.[1];
        // jsdom lays nothing out. `max-height` alone is what let it shrink.
        expect(frame).toMatch(/[\s;]height:\s*85vh;/);
        expect(frame).toMatch(/[\s;]min-height:\s*240px;/);
    });
});
