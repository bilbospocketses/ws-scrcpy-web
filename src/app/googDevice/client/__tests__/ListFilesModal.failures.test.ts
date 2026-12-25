// @vitest-environment jsdom

import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DeviceCommand, DIR, FakeFileDevice, FILE } from '../../../../testSupport/fakeFileDevice';
import { ListFilesModal } from '../ListFilesModal';

// A saved icon size sends the modal straight to the file browser.
vi.mock('../../../client/SettingsService', () => ({
    settingsService: {
        loadGlobal: async () => {},
        getGlobalCached: () => ({ iconSize: 24 }),
    },
}));

const TMP = '/data/local/tmp';
const APPS = `${TMP}/apps`;

let device: FakeFileDevice;
let modal: ListFilesModal;

const el = <T extends HTMLElement>(selector: string): T => modal['dialog'].querySelector<T>(selector)!;
const texts = (selector: string): (string | null)[] =>
    [...modal['dialog'].querySelectorAll(selector)].map((e) => e.textContent);
const openFolder = (path: string): void => el(`[data-path="${path}"]`).click();
const FAILED = '.list-files-loading.failed';
const count = (): string | null => el('.lf-footer-info').textContent;
const filter = (value: string): void => {
    const input = el<HTMLInputElement>('.list-files-filter input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
};
const sort = (field: string): void => el(`.list-files-header-${field}`).click();
/** Take the STAT of this folder, answer that it is one, and hand over its LIST. */
function listingOf(path: string): DeviceCommand {
    const stat = device.take('STAT', path);
    stat.stat(DIR);
    stat.close();
    return device.take('LIST', path);
}

beforeEach(async () => {
    device = new FakeFileDevice({
        [TMP]: [
            ['apps', DIR],
            ['a.txt', FILE],
            ['b.txt', FILE],
        ],
        '/data/local': [['tmp', DIR]],
    });
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(ListFilesModal.prototype as any, 'connectAndLoad').mockImplementation(function (this: any) {
        this.fsChannel = device;
        this.reloadDirectory(); // as the real one does once its channel is open
    });
    modal = new ListFilesModal('serial-1', 'Pixel', {});
    await vi.dynamicImportSettled();
    for (let i = 0; i < 10 && !modal['bodyEl'].firstChild; i++) await Promise.resolve();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('a folder the file browser could not open', () => {
    beforeEach(() => device.answer());

    it('says so in place of its files, with nothing to select', () => {
        openFolder(APPS);
        const list = listingOf(APPS);
        list.entry('partial.txt', FILE);
        list.fail('Permission denied');

        expect(texts(FAILED)).toEqual(['could not open this folder: Permission denied']);
        expect(texts('.list-files-row')).toEqual([]);
        expect(count()).toBe('');
        expect(el<HTMLInputElement>('.list-files-header-check').disabled).toBe(true);
        expect(el<HTMLButtonElement>('.lf-delete-btn').disabled).toBe(true);
        expect(el('.list-files-breadcrumb-current').textContent).toBe('apps');
    });

    it.each<[string, () => void, string]>([
        ['its listing is cut off', () => listingOf(APPS).close(1006), 'connection closed (1006)'],
        ['its listing is closed with a reason', () => listingOf(APPS).close(4001, 'bad command'), 'bad command'],
        ['it cannot be looked up', () => device.take('STAT', APPS).fail('Failed to stat'), 'Failed to stat'],
        ['the look-up ends without an answer', () => device.take('STAT', APPS).close(), 'no answer from the device'],
        ['the look-up is cut off', () => device.take('STAT', APPS).close(1006), 'connection closed (1006)'],
        [
            'it is no longer a folder',
            () => {
                const stat = device.take('STAT', APPS);
                stat.stat(0o120777);
                stat.close();
            },
            'not a folder',
        ],
    ])('says so when %s', (_what, fail, reason) => {
        openFolder(APPS);
        fail();
        expect(texts(FAILED)).toEqual([`could not open this folder: ${reason}`]);
        expect(el('.list-files-breadcrumb-current').textContent).toBe('apps');
    });

    it('says so when the command cannot be sent', () => {
        vi.spyOn(device, 'createChannel').mockImplementation(() => {
            throw new Error('Incorrect socket state');
        });
        openFolder(APPS);
        expect(texts(FAILED)).toEqual(['could not open this folder: Incorrect socket state']);
    });

    it('shows a reason from the device as text, never as markup', () => {
        openFolder(APPS);
        listingOf(APPS).fail('<img src=x onerror=alert(1)>');
        expect(el(FAILED).textContent).toBe('could not open this folder: <img src=x onerror=alert(1)>');
        expect(el(`${FAILED} img`)).toBeNull();
    });

    it('is not turned into an empty folder by a sort or the filter', () => {
        openFolder(APPS);
        listingOf(APPS).fail('Permission denied');
        sort('size');
        filter('x');
        filter('');
        expect(texts('.list-files-loading')).toEqual(['could not open this folder: Permission denied']);
        expect(count()).toBe('');
    });

    it('is left by a breadcrumb like any other', () => {
        openFolder(APPS);
        listingOf(APPS).fail('Permission denied');
        [...modal['dialog'].querySelectorAll<HTMLElement>('.list-files-breadcrumb-segment')].at(-1)!.click();
        device.answer();
        expect(texts(FAILED)).toEqual([]);
        expect(texts('.list-files-row-name')).toEqual(['apps', 'a.txt', 'b.txt']);
        expect(count()).toBe('3 items');
        expect(el<HTMLInputElement>('.list-files-header-check').disabled).toBe(false);
    });

    it('changes nothing when a later folder has overtaken it', () => {
        openFolder(APPS);
        const late = listingOf(APPS);
        modal['loadDirectory']('/data/local');
        late.fail('Permission denied');
        expect(texts('.list-files-loading')).toEqual(['loading...']);
        device.answer();
        expect(texts(FAILED)).toEqual([]);
        expect(texts('.list-files-row-name')).toEqual(['tmp']);
    });

    it('is not what a folder with nothing in it looks like', () => {
        openFolder(APPS);
        listingOf(APPS).close();
        expect(texts('.list-files-loading')).toEqual(['empty directory']);
        expect(texts(FAILED)).toEqual([]);
        expect(count()).toBe('0 items');
    });

    it('says a long reason on as many lines as it needs', () => {
        const css = fs.readFileSync(path.resolve('src', 'style', 'listfiles.css'), 'utf8');
        const rule = /\.list-files-loading\.failed\s*\{([^}]*)\}/.exec(css)?.[1];
        expect(rule).toMatch(/overflow-wrap:\s*anywhere;/);
    });

    it('says nothing when the dialog closes while a folder loads', () => {
        openFolder(APPS);
        modal.close();
        expect(texts(FAILED)).toEqual([]);
    });
});

describe('a folder still loading', () => {
    it('stays "loading..." whatever is sorted or typed in the filter', () => {
        device.answer();
        openFolder(APPS);
        sort('size');
        filter('x');
        expect(texts('.list-files-loading')).toEqual(['loading...']);
        expect(count()).toBe('');
    });
});

describe('a folder that is missing', () => {
    const missing = (path: string): void => {
        const stat = device.take('STAT', path);
        stat.stat(0);
        stat.close();
    };

    it('is replaced by the start folder', () => {
        device.answer();
        openFolder(APPS);
        missing(APPS);
        expect(device.asked()).toEqual([`STAT ${TMP}`]);
        device.answer();
        expect(el('.list-files-breadcrumb-current').textContent).toBe('tmp');
        expect(texts(FAILED)).toEqual([]);
    });

    it('is not asked for again and again when it is the start folder itself', () => {
        missing(TMP);
        expect(device.asked()).toEqual([]);
        expect(texts(FAILED)).toEqual(['could not open this folder: no such folder']);
    });
});

describe('transfers and messages in the footer', () => {
    beforeEach(() => device.answer());

    const download = (name: string): DeviceCommand => {
        el(`[data-path="${TMP}/${name}"] .list-files-action-download`).click();
        return device.take('RECV', `${TMP}/${name}`);
    };
    /** Whether × asks before it closes the dialog. */
    const asks = (): boolean => {
        const ask = vi.fn(() => false);
        vi.stubGlobal('confirm', ask);
        modal['confirmClose']();
        return ask.mock.calls.length > 0;
    };

    it.each<[string, (command: DeviceCommand) => void, string]>([
        ['fails', (command) => command.fail('Permission denied'), 'Permission denied'],
        ['is cut off', (command) => command.close(1006), 'connection closed (1006)'],
        ['gets no answer', (command) => command.close(), 'no answer from the device'],
    ])('ends a download that %s, and says why', (_what, end, reason) => {
        const command = download('a.txt');
        command.data('x');
        expect(asks()).toBe(true);
        end(command);
        expect(asks()).toBe(false);
        expect(count()).toBe(`download failed: a.txt: ${reason}`);
        expect(texts('.list-files-progress')).toEqual([]);
    });

    it('does not count a download that could not be asked for', () => {
        vi.spyOn(device, 'createChannel').mockImplementation(() => {
            throw new Error('Incorrect socket state');
        });
        el(`[data-path="${TMP}/a.txt"] .list-files-action-download`).click();
        expect(asks()).toBe(false);
        expect(count()).toBe('download failed: a.txt: Incorrect socket state');
    });

    it('counts a download that is done once, and still asks for the other', () => {
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
        const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const first = download('a.txt');
        const second = download('b.txt');
        first.done();
        first.close();
        expect(save).toHaveBeenCalledTimes(1);
        expect(asks()).toBe(true);
        second.fail('Permission denied');
        expect(asks()).toBe(false);
    });
});

describe('several transfers that fail', () => {
    const BIG = 'files over 50 MB cannot be downloaded yet';
    let log: ReturnType<typeof vi.spyOn>;
    const fail = (name: string, reason: string): void => {
        const command = device.take('RECV', `${TMP}/${name}`);
        command.fail(reason);
    };

    beforeEach(() => {
        device.folders[TMP] = ['v1.mp4', 'v2.mp4', 'v3.mp4', 'v4.mp4'].map((name) => [name, FILE]);
        modal['loadDirectory'](TMP);
        device.answer();
        log = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.useFakeTimers();
        el('.list-files-header-check').click();
        el('.lf-download-btn').click();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('are all named for as long as the message is up, and in the console', () => {
        fail('v1.mp4', BIG);
        expect(count()).toBe(`download failed: v1.mp4: ${BIG}`);
        vi.advanceTimersByTime(9_000);
        fail('v3.mp4', BIG);
        fail('v4.mp4', 'Permission denied');
        const all = `3 downloads failed: v1.mp4, v3.mp4: ${BIG}; v4.mp4: Permission denied`;
        expect(count()).toBe(all);
        vi.advanceTimersByTime(9_999);
        expect(count()).toBe(all);
        vi.advanceTimersByTime(1);
        expect(count()).not.toContain('failed');
        const lines = log.mock.calls.map((call: unknown[]) => call.join(' '));
        for (const name of ['v1.mp4', 'v3.mp4', 'v4.mp4']) {
            expect(lines.some((line: string) => line.includes(`download failed: ${name}: `))).toBe(true);
        }
    });

    const succeed = (name: string): void => {
        const command = device.take('RECV', `${TMP}/${name}`);
        command.data('x');
        command.done();
        command.close();
    };
    /** One more, by its button. */
    const start = (name: string): void => el(`[data-path="${TMP}/${name}"] .list-files-action-download`).click();

    it('are named together for as long as others are running, however far apart they fail', () => {
        fail('v1.mp4', BIG);
        vi.advanceTimersByTime(10_000);
        expect(count()).not.toContain('failed');
        vi.advanceTimersByTime(60 * 60_000);
        fail('v2.mp4', BIG);
        expect(count()).toBe(`2 downloads failed: v1.mp4, v2.mp4: ${BIG}`);
    });

    it.each([
        ['fails too', (): void => fail('v4.mp4', BIG)],
        ['is saved', (): void => succeed('v4.mp4')],
    ])('are forgotten 10 seconds after the last one %s', (_how, endLast) => {
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
        fail('v1.mp4', BIG);
        succeed('v2.mp4');
        succeed('v3.mp4');
        vi.advanceTimersByTime(30_000);
        endLast();
        vi.advanceTimersByTime(9_999);
        expect(modal['failedTransfers']).not.toEqual([]);
        vi.advanceTimersByTime(1);
        expect(modal['failedTransfers']).toEqual([]);
        start('v2.mp4');
        fail('v2.mp4', 'Permission denied');
        expect(count()).toBe('download failed: v2.mp4: Permission denied');
    });

    it('are kept when another has begun within those 10 seconds', () => {
        for (const name of ['v1.mp4', 'v2.mp4', 'v3.mp4', 'v4.mp4']) fail(name, BIG);
        vi.advanceTimersByTime(5_000);
        start('v1.mp4');
        vi.advanceTimersByTime(60_000);
        fail('v1.mp4', 'Permission denied');
        expect(count()).toContain('5 downloads failed: ');
        vi.advanceTimersByTime(10_000);
        expect(modal['failedTransfers']).toEqual([]);
    });

    it('are not taken off the screen by a delete that fails too', async () => {
        fail('v1.mp4', BIG);
        fail('v2.mp4', BIG);
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'no' }) })),
        );
        await modal['deleteFiles']([`${TMP}/v3.mp4`]);
        expect(count()).toBe(`2 downloads failed: v1.mp4, v2.mp4: ${BIG} \u00b7 delete failed: no`);
    });
});
