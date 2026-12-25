import '../../../style/listfiles.css';
import Protocol from '../../../common/AdbProtocol';
import { Multiplexer } from '../../../packages/multiplexer/Multiplexer';
import { BinaryWriter } from '../../BinaryWriter';
import { ManagerClient } from '../../client/ManagerClient';
import type { SettingsService } from '../../client/SettingsService';
import { basename, resolve } from '../../pathUtils';
import { Modal } from '../../ui/Modal';
import { debugLog } from '../../util/debugLog';
import { Entry } from '../Entry';
import { AdbkitFilePushStream } from '../filePush/AdbkitFilePushStream';
import FilePushHandler, { type DragAndPushListener, type PushUpdateParams } from '../filePush/FilePushHandler';
import { parseDataChunk, parseDentReply, parseFailReply, parseStatReply, readSyncReplyCode } from './adbSyncReply';
import { describeDeleteResponse, NO_ANSWER } from './deleteResult';
import { createFileIconForEntry } from './FileIconUtils';
import { attachFsChannelKeepAlive } from './fsChannelKeepAlive';
import { buildFslsInitData, buildMultiplexUrl } from './multiplexConnection';
import { describeTransferFailures, type TransferFailure } from './transferFailures';

const TAG = '[ListFilesModal]';
const DEFAULT_ICON_SIZE = 24;
const ICON_SIZES = [16, 20, 24, 28, 32];
const REMOVE_ROW_TIMEOUT = 2000;
const FOOTER_NOTE_TIMEOUT = 10000;
/** The folder the browser opens first, and falls back to from one that is missing. */
const START_PATH = '/data/local/tmp';

type SortField = 'name' | 'size' | 'date';
type SortDir = 'asc' | 'desc';

type Download = {
    cmd: string;
    receivedBytes: number;
    entry?: Entry | undefined;
    progressEl?: HTMLElement | undefined;
    chunks: Uint8Array[];
    path: string;
    pathToLoadAfter: string;
    /** For a STAT or LIST: the `loadSeq` it was asked for under. */
    load?: number | undefined;
    /** For a LIST: its entries so far. Its own, because two listings can arrive at once. */
    listing: Entry[];
    /** For a LIST: why some of the folder is not among them. */
    partial?: string | undefined;
    /** Why it failed, once the device has said so. The channel's close still follows. */
    failure?: string | undefined;
};

type Upload = {
    folder: string;
    row: HTMLElement;
    progressEl: HTMLElement;
    timeout: number | null;
};

function formatSize(bytes: number): string {
    if (bytes === 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
    return `${(bytes / 1073741824).toFixed(1)} GB`;
}

function formatDate(date: Date): string {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const year = String(date.getFullYear()).slice(2);
    const day = String(date.getDate()).padStart(2, '0');
    return `${months[date.getMonth()]} ${day} ${year}`;
}

export class ListFilesModal extends Modal implements DragAndPushListener {
    private readonly udid: string;
    private readonly params: {
        hostname?: string | undefined;
        port?: number | undefined;
        secure?: boolean | undefined;
        pathname?: string | undefined;
    };

    private iconSize = DEFAULT_ICON_SIZE;
    private settings?: SettingsService | undefined;
    private currentPath = START_PATH;
    private entries: Entry[] = [];
    private filteredEntries: Entry[] = [];
    private selectedPaths: Set<string> = new Set();
    private sortField: SortField = 'name';
    private sortDir: SortDir = 'asc';
    private filterText = '';
    /** Shown in place of files while there is no listing: "loading...", or why the folder did not open. */
    private placeholder?: HTMLElement | undefined;
    /** Why some of the folder on screen is missing from its list. */
    private partial?: string | undefined;
    /** Goes up whenever the list leaves the screen; an answer asked for under an older number is dropped. */
    private loadSeq = 0;
    /** The folder being loaded, until its listing is shown. */
    private loadingPath?: string | undefined;
    /** Running while a message has the footer; the item count waits for it. */
    private footerNoteTimer?: number | undefined;
    /** The transfers that failed, for the message: kept while others run, so that later ones are named with them. */
    private failedTransfers: TransferFailure[] = [];
    /** Running when the last transfer has ended with no message up; the failures before it go then. */
    private forgetTimer?: number | undefined;
    /** What the message says of a delete. */
    private deleteNote = '';
    /** How many items the device has been asked to delete, and has not answered for. */
    private deleting = 0;

    // WebSocket state
    private wsUrl = '';
    private channels: Set<Multiplexer> = new Set();
    private downloads: Map<Multiplexer, Download> = new Map();
    /** By the number of the upload, not by its name: two at once can have the same. */
    private uploads: Map<number, Upload> = new Map();
    private activeDownloads = 0;
    private activeUploads = 0;
    private reloadTimeout?: number | undefined;

    /** Set when the dialog closes: nothing may connect to the device any more. */
    private gone = false;

    // Upload infrastructure
    private filePushHandler?: FilePushHandler | undefined;
    private enterCount = 0;

    // DOM references
    private breadcrumbBar?: HTMLElement;
    private filterInput?: HTMLInputElement;
    private headerCheck?: HTMLInputElement;
    private fileListBody?: HTMLElement;
    private rowsContainer?: HTMLElement;
    // Footer elements are NOT stored during buildFooter() — ES2022 field initializers
    // clobber values set during super(). Query from DOM instead via getFooterEl().
    private dropZone?: HTMLElement;
    // uploadInput also queried from DOM (same ES2022 reason)

    constructor(
        udid: string,
        deviceLabel: string,
        params: {
            hostname?: string | undefined;
            port?: number | undefined;
            secure?: boolean | undefined;
            pathname?: string | undefined;
        },
    ) {
        super({ title: deviceLabel });
        this.dialog.classList.add('list-files-modal');

        this.udid = udid;
        this.params = params;

        // Add size picker button to header (left of X)
        const sizeBtn = document.createElement('button');
        sizeBtn.className = 'modal-close';
        sizeBtn.textContent = '\u229e'; // ⊞
        sizeBtn.title = 'icon size preference';
        sizeBtn.addEventListener('click', () => this.showSizePicker());
        this.addHeaderButton(sizeBtn);

        // Defer the saved-size check until after the global cache is warm; one
        // microtask is invisible to the user (icon-size open is not a hot path).
        void this.initIconSizeAndOpen();
    }

    /**
     * Async init: await loadGlobal() (cache hit after boot warm-up), then either
     * apply the saved icon size and open the file browser, or show the size picker.
     * Only this method reads icon size; `showSizePicker` uses getGlobalCached() for
     * the checkbox state (after this.settings is set here).
     */
    private async initIconSizeAndOpen(): Promise<void> {
        const { settingsService } = await import('../../client/SettingsService');
        this.settings = settingsService;
        await settingsService.loadGlobal(); // cache hit after boot warm-up
        const saved = settingsService.getGlobalCached()['iconSize'];
        // iconSize is "set" only when it is a positive number; 0 is the in-band
        // sentinel for "clear preference" (sizes are 16-32 so 0 is unambiguous).
        if (typeof saved === 'number' && saved > 0) {
            this.iconSize = saved;
            this.dialog.style.setProperty('--file-icon-size', `${this.iconSize}px`);
            this.initFileBrowser();
        } else {
            this.showSizePicker();
        }
    }

    // ── Modal overrides ──

    protected buildBody(_container: HTMLElement): void {
        // Empty — content is built after super() completes
    }

    protected override buildFooter(): HTMLElement | null {
        const footer = document.createElement('div');
        footer.className = 'list-files-footer';

        // Left: action buttons
        const actions = document.createElement('div');
        actions.className = 'list-files-footer-actions';

        const uploadBtn = document.createElement('button');
        uploadBtn.className = 'list-files-footer-btn lf-upload-btn';
        uploadBtn.textContent = 'upload';
        uploadBtn.addEventListener('click', () => this.triggerUpload());
        actions.appendChild(uploadBtn);

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'list-files-footer-btn delete lf-delete-btn';
        deleteBtn.textContent = 'delete';
        deleteBtn.disabled = true;
        deleteBtn.addEventListener('click', () => this.deleteSelected());
        actions.appendChild(deleteBtn);

        const downloadBtn = document.createElement('button');
        downloadBtn.className = 'list-files-footer-btn lf-download-btn';
        downloadBtn.textContent = 'download';
        downloadBtn.disabled = true;
        downloadBtn.addEventListener('click', () => this.downloadSelected());
        actions.appendChild(downloadBtn);

        footer.appendChild(actions);

        // Right: info
        const info = document.createElement('span');
        info.className = 'list-files-footer-info lf-footer-info';
        footer.appendChild(info);

        // Hidden file input for upload button
        const uploadInput = document.createElement('input');
        uploadInput.type = 'file';
        uploadInput.multiple = true;
        uploadInput.style.display = 'none';
        uploadInput.addEventListener('change', () => this.handleUploadInput());
        footer.appendChild(uploadInput);

        return footer;
    }

    protected override onEscapeKey(_event: Event): void {
        if (this.confirmClose()) this.close();
    }

    protected override onBackdropClick(_event: MouseEvent): void {
        if (this.confirmClose()) this.close();
    }

    protected override onCloseButtonClick(): void {
        if (this.confirmClose()) this.close();
    }

    protected override onBeforeClose(): void {
        this.gone = true;
        this.releaseConnection();
        clearTimeout(this.footerNoteTimer);
        clearTimeout(this.forgetTimer);
        clearTimeout(this.reloadTimeout);
    }

    /**
     * Let go of the device channel and of everything that lives on it: the upload
     * handler with its drop listeners, the commands, and the transfers, which
     * end here and so no longer count as running.
     */
    private releaseConnection(): void {
        // Clean up upload handler
        if (this.filePushHandler) {
            this.filePushHandler.release();
            this.filePushHandler = undefined;
        }

        // Close all open channels. What they were for is forgotten first: closing
        // one tells its listener at once, and an unanswered load is not a failed one.
        this.downloads.clear();
        this.channels.forEach((ch) => {
            if (ch.readyState === ch.OPEN || ch.readyState === ch.CONNECTING) {
                ch.close();
            }
        });
        this.channels.clear();
        this.uploads.clear();
        this.activeDownloads = 0;
        this.activeUploads = 0;
        this.forgetFailedTransfers();

        // Detach the keep-alive 'empty' handler before closing the FSLS channel
        // so the listener (and its hold on the channel) is released. (#38)
        if (this.detachFsChannelKeepAlive) {
            this.detachFsChannelKeepAlive();
            this.detachFsChannelKeepAlive = undefined;
        }

        // Close the FSLS channel. Forgotten first: its close listener takes one that
        // is still the dialog's for a lost connection.
        const channel = this.fsChannel;
        this.fsChannel = undefined;
        if (channel && (channel.readyState === channel.OPEN || channel.readyState === channel.CONNECTING)) {
            channel.close();
        }
    }

    // ── Transfer confirmation ──

    private hasActiveTransfers(): boolean {
        return this.activeDownloads > 0 || this.activeUploads > 0;
    }

    private confirmClose(): boolean {
        if (this.hasActiveTransfers()) {
            return confirm('transfers in progress \u2014 close anyway?');
        }
        return true;
    }

    // ── Size picker ──

    private showSizePicker(): void {
        this.bodyEl.innerHTML = '';
        this.clearList();

        const picker = document.createElement('div');
        picker.className = 'list-files-size-picker';

        const heading = document.createElement('h3');
        heading.textContent = 'icon size';
        picker.appendChild(heading);

        const options = document.createElement('div');
        options.className = 'list-files-size-options';

        let selectedSize = this.iconSize;

        ICON_SIZES.forEach((size) => {
            const opt = document.createElement('div');
            opt.className = 'list-files-size-option';
            if (size === selectedSize) opt.classList.add('selected');

            const preview = document.createElement('div');
            preview.innerHTML =
                '<svg viewBox="0 0 24 24" style="fill:currentColor"><path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zM6 20V4h7v5h5v11H6z"/></svg>';
            const svg = preview.querySelector('svg') as SVGElement;
            svg.style.width = `${size}px`;
            svg.style.height = `${size}px`;
            opt.appendChild(preview);

            const label = document.createElement('div');
            label.className = 'size-label';
            label.textContent = `${size}px`;
            opt.appendChild(label);

            opt.addEventListener('click', () => {
                options.querySelectorAll('.list-files-size-option').forEach((el) => {
                    el.classList.remove('selected');
                });
                opt.classList.add('selected');
                selectedSize = size;
            });

            options.appendChild(opt);
        });

        picker.appendChild(options);

        // Controls row
        const controls = document.createElement('div');
        controls.className = 'list-files-size-picker-controls';

        const saveLabel = document.createElement('label');
        const saveCheck = document.createElement('input');
        saveCheck.type = 'checkbox';
        // iconSize is "set" only when it is a positive number (0 is the in-band sentinel).
        const saved = this.settings?.getGlobalCached()['iconSize'];
        const hasSavedPref = typeof saved === 'number' && saved > 0;
        saveCheck.checked = hasSavedPref;
        saveLabel.appendChild(saveCheck);
        saveLabel.appendChild(document.createTextNode(' save preference (skip this dialog next time)'));
        controls.appendChild(saveLabel);

        const note = document.createElement('div');
        note.className = 'list-files-size-picker-note';
        const updateNote = (): void => {
            note.textContent = saveCheck.checked ? 'uncheck and click ok to clear saved preference' : '';
        };
        saveCheck.addEventListener('change', updateNote);
        updateNote();

        const okBtn = document.createElement('button');
        okBtn.className = 'list-files-footer-btn';
        okBtn.textContent = 'ok';
        okBtn.addEventListener('click', () => {
            this.iconSize = selectedSize;
            this.dialog.style.setProperty('--file-icon-size', `${this.iconSize}px`);
            if (saveCheck.checked) {
                // Fire-and-forget: modal close is not blocked on the write.
                void this.settings
                    ?.patchGlobal({ iconSize: this.iconSize })
                    .catch((e) => console.error('[ListFilesModal] patchGlobal iconSize failed', e));
            } else {
                // No per-key server delete exists; write the in-band sentinel 0 so the
                // server retains the key but the read sites treat it as "no preference".
                // (Valid sizes are 16-32, so 0 is unambiguously "cleared".)
                void this.settings
                    ?.patchGlobal({ iconSize: 0 })
                    .catch((e) => console.error('[ListFilesModal] patchGlobal iconSize clear failed', e));
            }
            this.initFileBrowser();
        });
        controls.appendChild(okBtn);

        picker.appendChild(controls);
        picker.appendChild(note);

        this.bodyEl.appendChild(picker);
    }

    // ── File browser initialization ──

    private initFileBrowser(): void {
        this.bodyEl.innerHTML = '';

        // Breadcrumb bar
        this.breadcrumbBar = document.createElement('div');
        this.breadcrumbBar.className = 'list-files-breadcrumbs';
        this.bodyEl.appendChild(this.breadcrumbBar);

        // Column headers
        const headerRow = document.createElement('div');
        headerRow.className = 'list-files-header';

        this.headerCheck = document.createElement('input');
        this.headerCheck.type = 'checkbox';
        this.headerCheck.className = 'list-files-header-check';
        this.headerCheck.addEventListener('change', () => this.toggleSelectAll());
        headerRow.appendChild(this.headerCheck);

        // Spacer for icon column — matches file icon width so columns align
        const iconSpacer = document.createElement('span');
        iconSpacer.className = 'list-files-header-icon-spacer';
        headerRow.appendChild(iconSpacer);

        const nameHeader = document.createElement('span');
        nameHeader.className = 'list-files-header-name';
        nameHeader.textContent = 'name';
        nameHeader.addEventListener('click', () => this.toggleSort('name'));
        headerRow.appendChild(nameHeader);

        // Spacer reserves the actions column width so size/date stay aligned
        // whether actions are visible (hover) or hidden (non-hover, folder rows)
        const actionsSpacer = document.createElement('span');
        actionsSpacer.className = 'list-files-header-actions-spacer';
        headerRow.appendChild(actionsSpacer);

        const sizeHeader = document.createElement('span');
        sizeHeader.className = 'list-files-header-size';
        sizeHeader.textContent = 'size';
        sizeHeader.addEventListener('click', () => this.toggleSort('size'));
        headerRow.appendChild(sizeHeader);

        const dateHeader = document.createElement('span');
        dateHeader.className = 'list-files-header-date';
        dateHeader.textContent = 'date';
        dateHeader.addEventListener('click', () => this.toggleSort('date'));
        headerRow.appendChild(dateHeader);

        // Scrollable file list — header is placed INSIDE this scroll container as
        // a sticky element so header and rows share the same viewport width when
        // a scrollbar appears (otherwise size/date columns would mis-align).
        this.fileListBody = document.createElement('div');
        this.fileListBody.className = 'list-files-body';
        this.fileListBody.appendChild(headerRow);
        this.rowsContainer = document.createElement('div');
        this.rowsContainer.className = 'list-files-rows';
        this.fileListBody.appendChild(this.rowsContainer);
        this.bodyEl.appendChild(this.fileListBody);

        // Drop zone overlay (hidden by default)
        this.dropZone = document.createElement('div');
        this.dropZone.className = 'list-files-dropzone';
        this.dropZone.textContent = 'drop files here';
        this.dropZone.style.display = 'none';
        this.bodyEl.appendChild(this.dropZone);

        // Set up drag-and-drop on the body element
        this.bodyEl.style.position = 'relative';

        // Connect WebSocket and load initial directory
        this.connectAndLoad();
    }

    // ── WebSocket connection ──

    private buildWebSocketUrl(): string {
        const { hostname, port, secure, pathname } = this.params;
        return buildMultiplexUrl({ hostname, port, secure, pathname });
    }

    // buildMultiplexUrl throws on a malformed device hostname/port; show a
    // friendly inline message and close instead of letting the throw abort the
    // modal open with an uncaught error. Mirrors ConnectModal's onError UI.
    private showConnectError(err: unknown): void {
        console.error('[ListFilesModal]', err);
        const errorEl = document.createElement('div');
        errorEl.className = 'list-files-modal-error';
        errorEl.textContent = `connection failed: ${err instanceof Error ? err.message : String(err)}`;
        errorEl.style.cssText =
            'padding: 24px; color: #f06c75; font-family: monospace; font-size: 14px; text-align: center;';
        this.bodyEl.innerHTML = '';
        this.clearList();
        this.bodyEl.appendChild(errorEl);
        // Close after 4s (long enough to read, short enough not to feel stuck).
        this.closeAfter(4000);
    }

    // The FSLS channel — a sub-multiplexer on the shared WebSocket multiplexer.
    // ManagerClient creates this via createChannel(getChannelInitData()).
    // loadDirectory creates command sub-channels on THIS channel, not on the root multiplexer.
    private fsChannel?: Multiplexer | undefined;
    // Disposer that removes the FSLS channel's keep-alive 'empty' handler.
    // Stored so onBeforeClose can detach it (the handler closes over nothing,
    // but leaving it registered keeps the listener — and the channel ref —
    // around). See attachFsChannelKeepAlive. (#38)
    private detachFsChannelKeepAlive?: (() => void) | undefined;

    private isConnected(): boolean {
        return this.fsChannel !== undefined && this.fsChannel.readyState === this.fsChannel.OPEN;
    }

    /**
     * Load the folder over the channel there is, or over a new one if there is
     * none: when the dialog opens, after the icon sizes, which replace the list
     * and nothing else, so that running transfers go on, and when a folder is
     * opened after the connection was lost.
     */
    private connectAndLoad(): void {
        if (this.gone) return;
        if (this.isConnected()) {
            this.reloadDirectory();
            return;
        }
        this.showLoading();
        // Still on its way: the folder is read as soon as it is open.
        if (this.fsChannel) return;
        // The upload handler of a lost one is still there, to refuse files with a message.
        this.releaseConnection();

        try {
            this.wsUrl = this.buildWebSocketUrl();
        } catch (err) {
            this.showConnectError(err);
            return;
        }

        // Get or create the shared root multiplexer (same pattern as ManagerClient/ShellModal)
        let mux = ManagerClient.sockets.get(this.wsUrl);
        if (!mux) {
            const ws = new WebSocket(this.wsUrl);
            ws.addEventListener('close', () => {
                ManagerClient.sockets.delete(this.wsUrl);
            });
            const newMux = Multiplexer.wrap(ws);
            newMux.on('empty', () => {
                newMux.close();
            });
            ManagerClient.sockets.set(this.wsUrl, newMux);
            mux = newMux;
        }

        // Create the FSLS channel on the root multiplexer.
        // This gives us a sub-multiplexer that the server routes to the FileListing handler.
        // Command sub-channels (STAT/LIST/RECV) are created on THIS channel.
        // At once, also when the socket is still connecting (the channel opens with
        // it): a new multiplexer without a channel closes its socket straight away.
        debugLog(TAG, 'wsUrl:', this.wsUrl, 'mux readyState:', mux.readyState, 'sockets:', [
            ...ManagerClient.sockets.keys(),
        ]);
        let channel: Multiplexer;
        try {
            channel = mux.createChannel(this.getChannelInitData());
        } catch (err) {
            console.error(TAG, 'Failed to create the FSLS channel:', err);
            this.failLoad(err instanceof Error ? err.message : String(err));
            return;
        }
        this.fsChannel = channel;
        debugLog(TAG, 'FSLS channel created, readyState:', channel.readyState);

        // The upload handler is there before the channel is open, so that a file
        // dropped meanwhile is refused with a message, not opened by the browser.
        this.filePushHandler = new FilePushHandler(this.bodyEl, new AdbkitFilePushStream(channel, this));
        this.filePushHandler.addEventListener(this);

        let opened = false;
        channel.addEventListener('open', () => {
            debugLog(TAG, 'FSLS channel opened, readyState:', channel.readyState);
            // Released before it had opened: the dialog has closed, or has a newer one.
            if (this.fsChannel !== channel) return;
            opened = true;
            this.reloadDirectory();
        });

        // Prevent the FSLS channel from being cleaned up by the root multiplexer's
        // 'empty' handler when it temporarily has no sub-channels (e.g., between STAT
        // finishing and LIST starting). We control the lifecycle via releaseConnection.
        // The disposer detaches this exact handler on release so it doesn't leak
        // (an inline arrow here would be unremovable).
        this.detachFsChannelKeepAlive = attachFsChannelKeepAlive(channel);

        channel.addEventListener('close', (ev) => {
            const ce = ev as CloseEvent;
            debugLog(TAG, 'FSLS channel closed, code:', ce.code, 'reason:', ce.reason);
            // Closed by releaseConnection, not lost.
            if (this.fsChannel !== channel) return;
            // Its commands and uploads are told of the close themselves. A list on
            // screen stays; opening a folder makes a new connection.
            this.fsChannel = undefined;
            if (!opened) this.failLoad(ce.reason || 'could not reach the server');
        });
    }

    /**
     * The folder the dialog is at, from the click that opens it: the breadcrumbs
     * and the list follow only when it has loaded. Where a file dropped now goes;
     * required by AdbkitFilePushStream (its FilePushTarget contract).
     */
    public getPath(): string {
        return this.loadingPath ?? this.currentPath;
    }

    // ── Footer element accessors (query from DOM to avoid ES2022 field clobbering) ──

    private getDeleteBtn(): HTMLButtonElement | null {
        return this.frameEl.querySelector('.lf-delete-btn') as HTMLButtonElement | null;
    }
    private getDownloadBtn(): HTMLButtonElement | null {
        return this.frameEl.querySelector('.lf-download-btn') as HTMLButtonElement | null;
    }
    private getFooterInfo(): HTMLElement | null {
        return this.frameEl.querySelector('.lf-footer-info');
    }
    private getUploadInput(): HTMLInputElement | null {
        return this.frameEl.querySelector('input[type="file"]') as HTMLInputElement | null;
    }

    // ── Directory listing protocol ──

    private getChannelInitData(): Uint8Array {
        return buildFslsInitData(this.udid);
    }

    private loadDirectory(path: string): void {
        debugLog(
            TAG,
            'loadDirectory:',
            path,
            'fsChannel:',
            !!this.fsChannel,
            'readyState:',
            this.fsChannel?.readyState,
        );
        // The icon size picker has the list's place; its ok reads the folder.
        if (!this.rowsContainer?.isConnected) return;
        this.loadingPath = path;
        this.filterText = '';
        if (this.filterInput) this.filterInput.value = '';
        if (!this.isConnected()) {
            this.connectAndLoad();
            return;
        }
        this.showLoading();

        // Use STAT first to determine if it's a dir
        this.sendCommand(Protocol.STAT, path, undefined, '', this.loadSeq);
    }

    /** Read the folder again: the one on its way, if the user is opening one. */
    private reloadDirectory(): void {
        this.loadDirectory(this.getPath());
    }

    /** An upload to this folder has ended: read it again if the dialog is still there. The list of another stays as it is. */
    private reloadAfterUpload(folder: string): void {
        if (this.isConnected() && folder === this.getPath()) this.reloadDirectory();
    }

    private downloadFile(path: string, entry: Entry): void {
        if (!this.isConnected()) {
            this.transferFailed('download', entry.name, 'not connected to the device');
            return;
        }
        this.activeDownloads++;
        this.sendCommand(Protocol.RECV, path, entry, '');
    }

    private sendCommand(cmd: string, path: string, entry?: Entry, pathToLoadAfter = '', load?: number): void {
        debugLog(
            TAG,
            'sendCommand:',
            cmd,
            path,
            'fsChannel:',
            !!this.fsChannel,
            'readyState:',
            this.fsChannel?.readyState,
        );
        if (!this.fsChannel) {
            debugLog(TAG, 'sendCommand BAILED — no fsChannel');
            return;
        }

        // Build command payload (STAT/LIST/RECV + path length + path)
        const pathBytes = new TextEncoder().encode(path);
        const cmdBytes = new TextEncoder().encode(cmd);
        const payload = new BinaryWriter(cmdBytes.length + 4 + pathBytes.length)
            .writeBytes(cmdBytes)
            .writeUInt32LE(pathBytes.length)
            .writeBytes(pathBytes)
            .toUint8Array();

        const download: Download = {
            cmd,
            receivedBytes: 0,
            path,
            entry,
            chunks: [],
            pathToLoadAfter,
            load,
            listing: [],
        };

        // Create a sub-channel on the FSLS channel with the command as channel init data
        // (this.ws.createChannel(payload))
        try {
            const channel = this.fsChannel.createChannel(payload);
            debugLog(TAG, 'Sub-channel created for', cmd, 'readyState:', channel.readyState);
            this.channels.add(channel);
            this.downloads.set(channel, download);

            const onMessage = (event: MessageEvent): void => {
                this.handleReply(channel, event);
            };
            const onClose = (event: CloseEvent): void => {
                const dl = this.downloads.get(channel);
                this.channels.delete(channel);
                this.downloads.delete(channel);
                channel.removeEventListener('message', onMessage);
                channel.removeEventListener('close', onClose);
                if (dl) this.endUnanswered(dl, event);
            };
            channel.addEventListener('message', onMessage);
            channel.addEventListener('close', onClose);
        } catch (err) {
            console.error(TAG, 'Failed to create sub-channel:', err);
            this.endCommand(download, err instanceof Error ? err.message : String(err));
        }
    }

    /**
     * The channel closed on a command that no reply had ended. For a LIST that is
     * the ordinary end: the server closes it with 1000 after the last DENT, and
     * sends no DONE. A STAT or a RECV has failed.
     */
    private endUnanswered(download: Download, { code, reason }: CloseEvent): void {
        let failure = download.failure;
        if (failure === undefined && code !== 1000) {
            failure = reason || `connection closed (${code})`;
        } else if (failure === undefined && download.cmd !== Protocol.LIST) {
            failure = 'no answer from the device';
        }
        this.endCommand(download, failure);
    }

    private endCommand(download: Download, failure: string | undefined): void {
        if (download.cmd === Protocol.RECV) {
            this.activeDownloads--;
            this.rowProgress(download.path)?.remove();
            this.transferFailed('download', basename(download.path), failure ?? 'no reason given');
        } else {
            this.endLoad(download, failure);
        }
    }

    /**
     * Show a complete listing, with nothing selected, or why there is none, unless
     * the list has moved on since it was asked for. A failed one shows none of its
     * entries: a part of a folder would pass for all of it. One the device could
     * read in part only is no failure: it comes with the reason, shown above it.
     */
    private endLoad(download: Download, failure: string | undefined): void {
        debugLog(TAG, 'directory listing ended,', download.listing.length, 'entries for path:', download.path, failure);
        if (download.load !== this.loadSeq) return;
        this.loadingPath = download.path;
        if (failure !== undefined) {
            this.failLoad(failure);
            return;
        }
        this.currentPath = download.path;
        this.loadingPath = undefined;
        this.placeholder = undefined;
        this.entries = download.listing;
        this.partial = download.partial;
        this.selectedPaths.clear();
        this.applyFilterAndSort();
        this.renderBreadcrumbs();
        this.renderFileList();
        this.updateFooterInfo();
    }

    /** Say in place of the files why the folder on its way did not open. The breadcrumbs lead on from it. */
    private failLoad(failure: string): void {
        this.currentPath = this.loadingPath ?? this.currentPath;
        this.loadingPath = undefined;
        this.showPlaceholder(`could not open this folder: ${failure}`, true);
        this.renderBreadcrumbs();
    }

    private handleReply(channel: Multiplexer, e: MessageEvent): void {
        const data = new Uint8Array(e.data);
        const reply = readSyncReplyCode(data);
        debugLog(TAG, 'handleReply:', reply, 'dataLen:', data.length);

        switch (reply) {
            case Protocol.DENT: {
                const entry = parseDentReply(data);
                // Skip '.' and '..'
                if (entry.name !== '.' && entry.name !== '..') {
                    this.downloads.get(channel)?.listing.push(entry);
                }
                return;
            }
            case Protocol.PART: {
                const download = this.downloads.get(channel);
                if (download) download.partial = parseFailReply(data) || 'no reason given';
                return;
            }
            case Protocol.DONE: {
                const download = this.downloads.get(channel);
                if (download?.entry?.isFile()) {
                    // File download complete
                    this.finishFileDownload(channel);
                } else if (download) {
                    // Directory listing complete; the close that follows has nothing left to show
                    this.downloads.delete(channel);
                    this.endLoad(download, download.failure);
                }
                return;
            }
            case Protocol.STAT: {
                const download = this.downloads.get(channel);
                if (!download) return;

                // Answered: the close that follows has nothing left to say.
                this.channels.delete(channel);
                this.downloads.delete(channel);
                // The list has moved on since this was asked for.
                if (download.load !== this.loadSeq) return;

                const { mode, size, mtime } = parseStatReply(data);
                const nameString = basename(download.path);

                if (mode === 0) {
                    console.error(TAG, `no entity "${download.path}"`);
                    // Fall back to the start folder, unless that is the one missing.
                    if (download.path === START_PATH) {
                        this.endLoad(download, 'no such folder');
                    } else {
                        this.loadDirectory(START_PATH);
                    }
                    return;
                }

                const entry = new Entry(nameString, mode, size, mtime);
                if (entry.isDirectory()) {
                    // It's a directory — send LIST
                    this.sendCommand(Protocol.LIST, download.path, entry, '', download.load);
                } else {
                    this.endLoad(download, 'not a folder');
                    // It's a file — download it
                    if (entry.isFile()) this.downloadFile(download.path, entry);
                }
                break;
            }
            case Protocol.FAIL: {
                const message = parseFailReply(data);
                console.error(TAG, `FAIL: ${message}`);
                // The close that follows ends the command, with this as its reason.
                const download = this.downloads.get(channel);
                if (download) download.failure = message || 'no reason given';
                return;
            }
            case Protocol.DATA: {
                const download = this.downloads.get(channel);
                if (!download) return;

                const chunk = parseDataChunk(data);
                download.chunks.push(chunk);
                download.receivedBytes += chunk.length;

                // Update progress bar in the file row
                if (download.entry) {
                    const rowEl = this.fileListBody?.querySelector(
                        `[data-path="${CSS.escape(download.path)}"]`,
                    ) as HTMLElement;
                    if (rowEl) {
                        let progressEl = rowEl.querySelector('.list-files-progress') as HTMLElement;
                        if (!progressEl) {
                            progressEl = document.createElement('div');
                            progressEl.className = 'list-files-progress';
                            rowEl.appendChild(progressEl);
                        }
                        const percent = (download.receivedBytes * 100) / download.entry.size;
                        progressEl.style.width = `${percent}%`;
                    }
                }
                return;
            }
            default:
                console.error(TAG, `unexpected reply "${reply}"`);
        }
    }

    /** The progress bar of a download, in its file's row, if that is on screen. */
    private rowProgress(path: string): HTMLElement | null | undefined {
        return this.fileListBody?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"] .list-files-progress`);
    }

    private finishFileDownload(channel: Multiplexer): void {
        const download = this.downloads.get(channel);
        if (!download) return;
        this.downloads.delete(channel);
        this.activeDownloads--;
        this.forgetFailedTransfers();

        // Clean progress bar
        const progressEl = this.rowProgress(download.path);
        if (progressEl) {
            progressEl.classList.add('finished');
            setTimeout(() => progressEl.remove(), 300);
        }

        const name = download.entry?.name ?? basename(download.path);
        const file = new File(download.chunks as BlobPart[], name, { type: 'application/octet-stream' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(file);
        a.download = name;
        a.click();
        URL.revokeObjectURL(a.href);

        this.updateFooterState();
    }

    // ── Sorting and filtering ──

    private applyFilterAndSort(): void {
        let filtered = this.entries;

        // Apply filter
        if (this.filterText) {
            const lower = this.filterText.toLowerCase();
            filtered = filtered.filter((e) => e.name.toLowerCase().includes(lower));
        }

        // Sort: directories always first
        filtered.sort((a, b) => {
            const aIsDir = a.isDirectory() ? 0 : 1;
            const bIsDir = b.isDirectory() ? 0 : 1;
            if (aIsDir !== bIsDir) return aIsDir - bIsDir;

            const dir = this.sortDir === 'asc' ? 1 : -1;
            switch (this.sortField) {
                case 'name':
                    return a.name.localeCompare(b.name) * dir;
                case 'size':
                    return (a.size - b.size) * dir;
                case 'date':
                    return (a.mtime.getTime() - b.mtime.getTime()) * dir;
                default:
                    return 0;
            }
        });

        this.filteredEntries = filtered;
    }

    private toggleSort(field: SortField): void {
        if (this.sortField === field) {
            this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
            this.sortField = field;
            this.sortDir = 'asc';
        }
        this.applyFilterAndSort();
        this.renderFileList();
        this.updateSortArrows();
    }

    private updateSortArrows(): void {
        const headerRow = this.bodyEl.querySelector('.list-files-header');
        if (!headerRow) return;
        headerRow.querySelectorAll('.list-files-sort-arrow').forEach((el) => {
            el.remove();
        });

        const selector =
            this.sortField === 'name'
                ? '.list-files-header-name'
                : this.sortField === 'size'
                  ? '.list-files-header-size'
                  : '.list-files-header-date';
        const headerEl = headerRow.querySelector(selector);
        if (headerEl) {
            const arrow = document.createElement('span');
            arrow.className = 'list-files-sort-arrow';
            arrow.textContent = this.sortDir === 'asc' ? ' \u25b2' : ' \u25bc';
            headerEl.appendChild(arrow);
        }
    }

    // ── Breadcrumbs ──

    private renderBreadcrumbs(): void {
        if (!this.breadcrumbBar) return;
        this.breadcrumbBar.innerHTML = '';

        const parts = this.currentPath.split('/').filter(Boolean);

        // Root segment
        const rootSeg = document.createElement('span');
        rootSeg.className = 'list-files-breadcrumb-segment';
        rootSeg.textContent = '/';
        rootSeg.addEventListener('click', () => this.loadDirectory('/'));
        this.breadcrumbBar.appendChild(rootSeg);

        parts.forEach((part, i) => {
            const sep = document.createElement('span');
            sep.className = 'list-files-breadcrumb-separator';
            sep.textContent = '/';
            this.breadcrumbBar!.appendChild(sep);

            const isLast = i === parts.length - 1;
            const seg = document.createElement('span');
            if (isLast) {
                seg.className = 'list-files-breadcrumb-current';
                seg.textContent = part;
            } else {
                seg.className = 'list-files-breadcrumb-segment';
                seg.textContent = part;
                const targetPath = `/${parts.slice(0, i + 1).join('/')}`;
                seg.addEventListener('click', () => this.loadDirectory(targetPath));
            }
            this.breadcrumbBar!.appendChild(seg);
        });

        // Filter input (right side)
        const filterWrap = document.createElement('span');
        filterWrap.className = 'list-files-filter';
        this.filterInput = document.createElement('input');
        this.filterInput.type = 'text';
        this.filterInput.placeholder = 'filter...';
        this.filterInput.value = this.filterText;
        this.filterInput.addEventListener('input', () => {
            this.filterText = this.filterInput?.value ?? '';
            this.applyFilterAndSort();
            this.renderFileList();
            this.updateFooterState();
        });
        filterWrap.appendChild(this.filterInput);
        this.breadcrumbBar.appendChild(filterWrap);
    }

    // ── File list rendering ──

    private renderFileList(): void {
        this.renderFiles();
        this.showUploadRows();
    }

    /** Above the files, the rows of the uploads on their way to this folder. */
    private showUploadRows(): void {
        for (const { folder, row } of this.uploads.values()) {
            if (folder === this.getPath()) this.rowsContainer?.prepend(row);
        }
    }

    private renderFiles(): void {
        if (!this.rowsContainer) return;
        // No listing to show, whatever is sorted or typed in the filter.
        if (this.placeholder) {
            this.rowsContainer.replaceChildren(this.placeholder);
            return;
        }
        this.rowsContainer.innerHTML = '';
        this.updateHeaderCheck();
        if (this.partial !== undefined) {
            const note = document.createElement('div');
            note.className = 'list-files-partial';
            note.textContent = `some of this folder could not be read: ${this.partial}`;
            this.rowsContainer.appendChild(note);
        }

        if (this.filteredEntries.length === 0) {
            // Not "empty": what is missing may be all there is.
            if (this.partial !== undefined && !this.filterText) return;
            this.rowsContainer.appendChild(this.messageRow(this.filterText ? 'no matching files' : 'empty directory'));
            return;
        }

        this.filteredEntries.forEach((entry) => {
            const row = this.createFileRow(entry);
            this.rowsContainer!.appendChild(row);
        });

        this.updateSortArrows();
    }

    private createFileRow(entry: Entry): HTMLElement {
        const row = document.createElement('div');
        row.className = 'list-files-row';
        const entryPath = resolve(this.currentPath, entry.name);
        row.setAttribute('data-path', entryPath);

        if (entry.isDirectory()) {
            row.classList.add('directory');
        }

        if (this.selectedPaths.has(entryPath)) {
            row.classList.add('selected');
        }

        // Checkbox
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'list-files-row-check';
        check.checked = this.selectedPaths.has(entryPath);
        check.addEventListener('change', (e) => {
            e.stopPropagation();
            if (check.checked) {
                this.selectedPaths.add(entryPath);
                row.classList.add('selected');
            } else {
                this.selectedPaths.delete(entryPath);
                row.classList.remove('selected');
            }
            this.updateHeaderCheck();
            this.updateFooterState();
        });
        check.addEventListener('click', (e) => e.stopPropagation());
        row.appendChild(check);

        // Icon
        const icon = createFileIconForEntry(entry.name, entry.isDirectory(), entry.isSymbolicLink());
        row.appendChild(icon);

        // Name
        const nameSpan = document.createElement('span');
        nameSpan.className = 'list-files-row-name';
        nameSpan.textContent = entry.name;
        row.appendChild(nameSpan);

        // Hover actions (reserved column — always takes space, visibility toggled on hover)
        const actions = document.createElement('div');
        actions.className = 'list-files-row-actions';

        if (entry.isFile()) {
            const dlBtn = document.createElement('button');
            dlBtn.className = 'list-files-action-btn list-files-action-download';
            dlBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>';
            dlBtn.title = 'download';
            dlBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.downloadFile(entryPath, entry);
            });
            actions.appendChild(dlBtn);
        }

        const delBtn = document.createElement('button');
        delBtn.className = 'list-files-action-btn list-files-action-delete';
        delBtn.innerHTML =
            '<svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
        delBtn.title = 'delete';
        delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (confirm(`delete "${entry.name}"?`)) {
                this.deleteFiles([entryPath]);
            }
        });
        actions.appendChild(delBtn);

        row.appendChild(actions);

        // Size
        const sizeSpan = document.createElement('span');
        sizeSpan.className = 'list-files-row-size';
        sizeSpan.textContent = entry.isDirectory() ? '' : formatSize(entry.size);
        row.appendChild(sizeSpan);

        // Date
        const dateSpan = document.createElement('span');
        dateSpan.className = 'list-files-row-date';
        dateSpan.textContent = formatDate(entry.mtime);
        row.appendChild(dateSpan);

        // Row click: navigate into directories
        row.addEventListener('click', () => {
            if (entry.isDirectory()) {
                this.loadDirectory(entryPath);
            }
        });

        return row;
    }

    /** The one line shown in place of rows: loading, a failure, an empty folder, or no match. */
    private messageRow(text: string, failed = false): HTMLElement {
        const row = document.createElement('div');
        row.className = 'list-files-loading';
        row.classList.toggle('failed', failed);
        row.textContent = text;
        return row;
    }

    private showLoading(): void {
        this.showPlaceholder('loading...');
    }

    /** Show this in place of files until a listing is in, with nothing to select or count. */
    private showPlaceholder(text: string, failed = false): void {
        this.placeholder = this.messageRow(text, failed);
        this.clearList();
        this.renderFileList();
    }

    // ── Selection ──

    /**
     * The list leaves the screen: for a load, a failure, the icon size picker or an error.
     * Every place that takes it away calls this, so that no file can be selected,
     * counted or deleted that is not shown, and no late answer brings one back.
     */
    private clearList(): void {
        this.loadSeq++;
        this.entries = [];
        this.filteredEntries = [];
        this.selectedPaths.clear();
        this.updateHeaderCheck();
        this.updateFooterState();
    }

    /** The selected paths among the rows on screen: what the filter hides is not acted on. */
    private shownSelection(): string[] {
        return this.filteredEntries
            .map((e) => resolve(this.currentPath, e.name))
            .filter((path) => this.selectedPaths.has(path));
    }

    private toggleSelectAll(): void {
        if (!this.headerCheck) return;
        const selectAll = this.headerCheck.checked;

        if (selectAll) {
            this.filteredEntries.forEach((entry) => {
                this.selectedPaths.add(resolve(this.currentPath, entry.name));
            });
        } else {
            // Only what is shown: a file the filter hides keeps its selection.
            for (const path of this.shownSelection()) this.selectedPaths.delete(path);
        }

        // Update all visible checkboxes
        this.fileListBody?.querySelectorAll('.list-files-row[data-path]').forEach((row) => {
            const check = row.querySelector('.list-files-row-check') as HTMLInputElement;
            if (check) check.checked = selectAll;
            row.classList.toggle('selected', selectAll);
        });

        this.updateHeaderCheck();
        this.updateFooterState();
    }

    private updateHeaderCheck(): void {
        if (!this.headerCheck) return;
        const total = this.filteredEntries.length;
        const selected = this.shownSelection().length;
        // Also while there is no listing: there are no entries then either.
        this.headerCheck.disabled = total === 0;
        this.headerCheck.checked = total > 0 && selected === total;
        this.headerCheck.indeterminate = selected > 0 && selected < total;
    }

    // ── Footer state ──

    private updateFooterState(): void {
        const hasSelection = this.shownSelection().length > 0;
        const hasDirSelection = this.filteredEntries.some(
            (e) => e.isDirectory() && this.selectedPaths.has(resolve(this.currentPath, e.name)),
        );
        // Download disabled when ANY directory is selected (can't download dirs over ADB)
        const canDownload = hasSelection && !hasDirSelection;

        const delBtn = this.getDeleteBtn();
        if (delBtn) delBtn.disabled = !hasSelection;
        const dlBtn = this.getDownloadBtn();
        if (dlBtn) dlBtn.disabled = !canDownload;

        this.updateFooterInfo();
    }

    private updateFooterInfo(): void {
        const info = this.getFooterInfo();
        if (!info) return;
        const parts: string[] = [];
        if (this.footerNoteTimer !== undefined) {
            // The message has the place of the count for its time.
            parts.push(describeTransferFailures(this.failedTransfers), this.deleteNote);
        } else if (!this.placeholder && this.rowsContainer?.isConnected) {
            // Nothing to count while there is no list.
            const selectedCount = this.shownSelection().length;
            const totalCount = this.filteredEntries.length;
            parts.push(selectedCount > 0 ? `${selectedCount} selected / ${totalCount} items` : `${totalCount} items`);
        }
        // Beside either, for as long as it takes: a large folder can take the device minutes.
        if (this.deleting > 0) {
            parts.push(`deleting ${this.deleting} item${this.deleting > 1 ? 's' : ''} on the device...`);
        }
        info.textContent = parts.filter(Boolean).join(' \u00b7 ');
    }

    private transferFailed(kind: TransferFailure['kind'], name: string, reason: string): void {
        console.error(TAG, `${kind} failed: ${name}: ${reason}`);
        this.failedTransfers.push({ kind, name, reason });
        this.showFooterNote();
    }

    /**
     * Forget the transfers that failed, a while after the last one has ended: a list
     * that is kept for the next failure must not be there for one of another day. A
     * message that is up does it when its own time is over.
     */
    private forgetFailedTransfers(): void {
        clearTimeout(this.forgetTimer);
        if (this.failedTransfers.length === 0 || this.hasActiveTransfers()) return;
        this.forgetTimer = window.setTimeout(() => {
            if (this.footerNoteTimer === undefined && !this.hasActiveTransfers()) this.failedTransfers = [];
        }, FOOTER_NOTE_TIMEOUT);
    }

    private showDeleteNote(note: string): void {
        this.deleteNote = note;
        this.showFooterNote();
    }

    /**
     * Give the footer to the message for its time, which starts again with each
     * failure; a listing that comes in meanwhile does not take it back.
     */
    private showFooterNote(): void {
        clearTimeout(this.footerNoteTimer);
        this.footerNoteTimer = window.setTimeout(() => {
            this.footerNoteTimer = undefined;
            this.deleteNote = '';
            if (!this.hasActiveTransfers()) this.failedTransfers = [];
            this.updateFooterInfo();
        }, FOOTER_NOTE_TIMEOUT);
        this.updateFooterInfo();
    }

    // ── Download ──

    private downloadSelected(): void {
        this.filteredEntries.forEach((entry) => {
            if (entry.isFile()) {
                const path = resolve(this.currentPath, entry.name);
                if (this.selectedPaths.has(path)) {
                    this.downloadFile(path, entry);
                }
            }
        });
    }

    // ── Upload ──

    private triggerUpload(): void {
        this.getUploadInput()?.click();
    }

    private handleUploadInput(): void {
        const input = this.getUploadInput();
        if (!input?.files) return;
        const files = Array.from(input.files);
        if (files.length === 0) return;

        // Use the FilePushHandler directly
        if (this.filePushHandler) {
            this.filePushHandler.onFilesDrop(files);
        } else {
            for (const { name } of files) this.onError('not connected to the device', name);
        }

        // Reset input so the same file can be uploaded again
        if (input) input.value = '';
    }

    // DragAndPushListener interface
    public onDragEnter(): boolean {
        if (this.enterCount === 0 && this.dropZone) {
            this.dropZone.style.display = 'flex';
        }
        this.enterCount++;
        return true;
    }

    public onDragLeave(): boolean {
        this.enterCount--;
        if (this.enterCount < 0) this.enterCount = 0;
        if (this.enterCount === 0 && this.dropZone) {
            this.dropZone.style.display = 'none';
        }
        return true;
    }

    public onDrop(): boolean {
        this.enterCount = 0;
        if (this.dropZone) this.dropZone.style.display = 'none';
        return true;
    }

    public onFilePushUpdate(data: PushUpdateParams): void {
        const { upload: number, folder, fileName, progress, error, message, finished } = data;
        let upload = this.uploads.get(number);

        if (!upload) {
            // Create an upload row in the file list
            const row = document.createElement('div');
            row.className = 'list-files-row';
            row.id = `upload-${number}`;

            const spacer = document.createElement('input');
            spacer.type = 'checkbox';
            spacer.className = 'list-files-row-check';
            spacer.disabled = true;
            row.appendChild(spacer);

            const icon = createFileIconForEntry(fileName, false, false);
            row.appendChild(icon);

            const nameSpan = document.createElement('span');
            nameSpan.className = 'list-files-row-name';
            nameSpan.textContent = `${fileName}: ${message}`;
            row.appendChild(nameSpan);

            const progressEl = document.createElement('div');
            progressEl.className = 'list-files-progress';
            row.appendChild(progressEl);

            upload = { folder, row, progressEl, timeout: null };
            this.uploads.set(number, upload);
            this.activeUploads++;

            // At the top of the rows container, not of the scroll body, so that
            // the row doesn't appear above the sticky header.
            this.showUploadRows();
        }

        const { row, progressEl } = upload;
        const nameSpan = row.querySelector('.list-files-row-name');

        if (error) {
            this.uploads.delete(number);
            this.activeUploads--;
            progressEl.style.width = '100%';
            progressEl.classList.add('error');
            if (nameSpan) nameSpan.textContent = `${fileName}: ${message}`;
            // The row goes soon, and may not be on screen at all.
            this.transferFailed('upload', fileName, message);
            if (!upload.timeout) {
                upload.timeout = window.setTimeout(() => {
                    row.remove();
                    // Not over a lost connection: the list that is there stays.
                    this.reloadAfterUpload(folder);
                }, REMOVE_ROW_TIMEOUT);
            }
        } else {
            if (nameSpan) nameSpan.textContent = `${fileName}: ${message}`;
            progressEl.style.width = `${progress}%`;
        }

        if (finished && !error) {
            this.uploads.delete(number);
            this.activeUploads--;
            this.forgetFailedTransfers();
            // The one of another folder may be waiting to be read again: leave that.
            if (folder !== this.getPath()) return;
            // Debounce reload — multiple files finishing rapidly should trigger one reload
            if (this.reloadTimeout) clearTimeout(this.reloadTimeout);
            this.reloadTimeout = window.setTimeout(() => {
                this.reloadTimeout = undefined;
                this.reloadAfterUpload(folder);
            }, 500);
        }
    }

    public onError(error: string | Error, fileName: string): void {
        this.transferFailed('upload', fileName, error instanceof Error ? error.message : error);
    }

    // ── Delete ──

    private deleteSelected(): void {
        const paths = this.shownSelection();
        if (paths.length === 0) return;
        const count = paths.length;
        if (!confirm(`delete ${count} item${count > 1 ? 's' : ''}?`)) return;
        this.deleteFiles(paths);
    }

    private async deleteFiles(paths: string[]): Promise<void> {
        const folder = this.getPath();
        this.deleting += paths.length;
        this.updateFooterInfo();
        try {
            const resp = await fetch('/api/devices/files/delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ udid: this.udid, paths }),
            });
            // A non-OK answer may carry no parsable body; a 2xx that does
            // not parse still counts as no answer, below.
            let body: unknown;
            try {
                body = await resp.json();
            } catch (parseErr) {
                if (resp.ok) throw parseErr;
                body = undefined;
            }
            const failure = describeDeleteResponse(resp.status, resp.ok, body);
            if (failure) {
                console.error(TAG, `delete errors:\n${failure.details.join('\n')}`);
                this.showDeleteNote(failure.message);
            }
        } catch (err) {
            // The browser gave up on the request, or lost it. The server has not.
            console.error(TAG, `${NO_ANSWER}:`, err);
            this.showDeleteNote(NO_ANSWER);
        }
        this.deleting -= paths.length;
        this.updateFooterInfo();
        // The folder the items were in has changed, and so has one inside a deleted
        // folder, opened meanwhile. Any other has not: its ticks and its filter stay.
        const open = this.getPath();
        const isDeleted = paths.some((path) => open === path || open.startsWith(`${path}/`));
        if (open === folder || isDeleted) this.reloadDirectory();
    }
}
