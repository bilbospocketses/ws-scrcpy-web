import type { ParamsStreamScrcpy } from '../../../types/ParamsStreamScrcpy';
import type { BasePlayer } from '../../player/BasePlayer';
import { startStream } from '../../public/startStream';
import type { StartStreamOptions, StreamHandle } from '../../public/types';
import { Modal } from '../../ui/Modal';
import type VideoSettings from '../../VideoSettings';

export class ConnectModal extends Modal {
    private handle?: StreamHandle | undefined;
    private readonly params: ParamsStreamScrcpy;
    private readonly player: BasePlayer;
    private readonly fitToScreen: boolean;
    private readonly videoSettings: VideoSettings;
    private readonly deviceLabel: string;
    private readonly deviceKind?: 'phone' | 'tablet' | 'tv' | undefined;
    private fitObserver?: ResizeObserver | undefined;
    private findStreamObserver?: MutationObserver | undefined;
    private paneObserver?: MutationObserver | undefined;

    constructor(
        params: ParamsStreamScrcpy,
        player: BasePlayer,
        fitToScreen: boolean,
        videoSettings: VideoSettings,
        deviceLabel: string,
        deviceKind?: 'phone' | 'tablet' | 'tv',
    ) {
        super({ title: deviceLabel });
        this.dialog.classList.add('connect-modal');
        // Which device this stream is, for a stream link entered again while it is open (#995).
        this.dialog.dataset['udid'] = params.udid;

        // A docked shell keeps focus on xterm's hidden textarea, and its dialog
        // stops keys from reaching the page. Clicking the stream (video or HUD)
        // must hand the keyboard back, or typing would still go to the shell.
        this.dialog.addEventListener('pointerdown', (event) => {
            const target = event.target;
            if (!(target instanceof Element) || target.closest('dialog.modal-hosted')) {
                return;
            }
            const active = document.activeElement;
            if (active instanceof HTMLElement && active.closest('dialog.modal-hosted')) {
                active.blur();
            }
            this.dialog.focus({ preventScroll: true });
        });

        this.params = params;
        this.player = player;
        this.fitToScreen = fitToScreen;
        this.videoSettings = videoSettings;
        this.deviceLabel = deviceLabel;
        this.deviceKind = deviceKind;
        this.start();
    }

    // The stream viewer is the one dialog that does not consume its own keys:
    // they are forwarded to the device by the stream's keyboard handlers.
    protected override ownsKeyboard(): boolean {
        return false;
    }

    private start(): void {
        const bounds = this.videoSettings.bounds;
        const maxDim = bounds ? Math.max(bounds.width, bounds.height) : 0;
        const maxSize = maxDim > 0 ? maxDim : undefined;
        const codec = normalizeCodec(this.params.videoCodec);

        this.handle = startStream(this.bodyEl, this.params.udid, {
            host: this.params.hostname || undefined,
            port: this.params.port || undefined,
            secure: this.params.secure || undefined,
            pathname: this.params.pathname || undefined,
            codec,
            encoder: this.params.encoderName,
            bitrate: this.videoSettings.bitrate || undefined,
            maxFps: this.videoSettings.maxFps || undefined,
            maxSize,
            // The dialog's advanced settings: dropping these let the viewport
            // override the dialog's max size and pinned the i-frame interval at 2.
            fitToScreen: this.fitToScreen,
            iFrameInterval: this.videoSettings.iFrameInterval || undefined,
            codecOptions: this.videoSettings.codecOptions || undefined,
            displayId: this.videoSettings.displayId || undefined,
            audio: this.params.audioEnabled,
            audioSource: this.params.audioSource,
            audioCodec: this.params.audioCodec as 'opus' | 'aac' | 'flac' | 'raw' | undefined,
            stayAwake: this.params.stayAwake,
            keyboard: true,
            deviceKind: this.deviceKind,
            showDeviceTools: true,
            onDisconnect: () => this.close(),
            onError: (err) => {
                console.error('[ConnectModal]', err);
                this.showError(err);
            },
        });

        this.watchStreamWidth();
    }

    /**
     * The connect frame is `width: fit-content`, so a header minimum (title +
     * theme/close controls) can make it wider than the video + toolbar. The
     * extra width is the body's black background: a black bar to the right of
     * the mirror. The CSS `contain` fix handles browsers that support it; this
     * measures the real stream width after layout and pins the frame to it, so
     * short windows and long labels behave the same everywhere.
     *
     * clientWidth, not getBoundingClientRect(): the modal's entry transform
     * scales the rect for 200ms, which would otherwise pin the frame to 96% of
     * the video and shrink it repeatedly.
     */
    private watchStreamWidth(): void {
        // Windows docked beside the stream (the shell pane) are children of the
        // frame, not of the body, so the frame must grow by their width too.
        const dockedPanes = (): HTMLElement[] =>
            Array.from(this.frameEl.querySelectorAll<HTMLElement>('dialog.modal-hosted[open]'));

        const apply = (): void => {
            const canvas = this.bodyEl.querySelector('canvas.video-layer') as HTMLCanvasElement | null;
            const toolbar = this.bodyEl.querySelector('.control-buttons-list') as HTMLElement | null;
            if (!canvas || !toolbar) return;
            const paneWidth = dockedPanes().reduce((total, pane) => total + pane.offsetWidth, 0);
            this.dialog.classList.toggle('has-docked-pane', paneWidth > 0);
            this.dialog.style.setProperty('--stream-pane-width', `${paneWidth}px`);
            const width = canvas.clientWidth + toolbar.clientWidth + paneWidth;
            if (width > 0) {
                this.frameEl.style.width = `${width}px`;
            }
        };

        const observe = (): void => {
            this.fitObserver?.disconnect();
            this.fitObserver = undefined;
            const canvas = this.bodyEl.querySelector('canvas.video-layer') as HTMLCanvasElement | null;
            if (canvas && typeof ResizeObserver !== 'undefined') {
                this.fitObserver = new ResizeObserver(apply);
                this.fitObserver.observe(canvas);
                const toolbar = this.bodyEl.querySelector('.control-buttons-list');
                if (toolbar) this.fitObserver.observe(toolbar);
                for (const pane of dockedPanes()) this.fitObserver.observe(pane);
            }
            apply();
        };

        apply();
        if (typeof MutationObserver === 'undefined') return;
        this.findStreamObserver = new MutationObserver(() => {
            const canvas = this.bodyEl.querySelector('canvas.video-layer');
            if (!canvas) return;
            this.findStreamObserver?.disconnect();
            this.findStreamObserver = undefined;
            observe();
            // Panes are opened and closed long after the stream starts: a
            // direct-children observer catches both, without watching the
            // terminal's own output churn.
            this.paneObserver = new MutationObserver(() => observe());
            this.paneObserver.observe(this.frameEl, { childList: true });
        });
        this.findStreamObserver.observe(this.bodyEl, { childList: true, subtree: true });
    }

    private showError(err: Error): void {
        // Show the error inline for a few seconds so the user sees why the stream failed.
        this.bodyEl.innerHTML = '';
        const errorEl = document.createElement('div');
        errorEl.className = 'connect-modal-error';
        errorEl.textContent = `stream failed: ${err.message}`;
        this.bodyEl.appendChild(errorEl);

        // Icon-only so the body's textContent stays exactly the error sentence
        // the existing tests assert. The 4 s auto-close remains; Retry cancels it.
        const actions = document.createElement('div');
        actions.className = 'connect-modal-error-actions';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'connect-modal-retry';
        retry.title = 'Retry';
        retry.setAttribute('aria-label', 'Retry');
        retry.innerHTML =
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
            '<path d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/>' +
            '</svg>';
        retry.addEventListener('click', () => this.retry());
        actions.appendChild(retry);
        this.bodyEl.appendChild(actions);

        // Close after 4s (long enough to read, short enough not to feel stuck).
        this.closeAfter(4000);
    }

    private retry(): void {
        // A fresh modal is the whole retry: stopping this stream would fire its
        // disconnect callback and close this dialog, so let close() own that and
        // start the replacement after it.
        const { params, player, fitToScreen, videoSettings, deviceLabel, deviceKind } = this;
        this.cancelCloseAfter();
        this.close();
        new ConnectModal(params, player, fitToScreen, videoSettings, deviceLabel, deviceKind);
    }

    protected buildBody(_container: HTMLElement): void {
        // Empty — startStream populates the container after super() completes
    }

    protected override onEscapeKey(_event: Event): void {
        // Block — UHID keyboard capture needs Escape
    }

    protected override onBackdropClick(_event: MouseEvent): void {
        // Block — protect stream from accidental close
    }

    protected override onBeforeClose(): void {
        this.findStreamObserver?.disconnect();
        this.findStreamObserver = undefined;
        this.paneObserver?.disconnect();
        this.paneObserver = undefined;
        this.fitObserver?.disconnect();
        this.fitObserver = undefined;
        this.handle?.stop();
        this.handle = undefined;
    }
}

function normalizeCodec(codec: string | undefined): StartStreamOptions['codec'] {
    if (codec === 'h264' || codec === 'h265' || codec === 'av1' || codec === 'vp8' || codec === 'vp9') return codec;
    return undefined;
}
