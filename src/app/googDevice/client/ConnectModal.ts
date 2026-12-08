import type { ParamsStreamScrcpy } from '../../../types/ParamsStreamScrcpy';
import type { BasePlayer } from '../../player/BasePlayer';
import { startStream } from '../../public/startStream';
import type { StartStreamOptions, StreamHandle } from '../../public/types';
import { Modal } from '../../ui/Modal';
import type VideoSettings from '../../VideoSettings';

export class ConnectModal extends Modal {
    private handle?: StreamHandle | undefined;
    private fitObserver?: ResizeObserver | undefined;
    private findStreamObserver?: MutationObserver | undefined;

    constructor(
        params: ParamsStreamScrcpy,
        _player: BasePlayer,
        fitToScreen: boolean,
        videoSettings: VideoSettings,
        deviceLabel: string,
        deviceKind?: 'phone' | 'tablet' | 'tv',
    ) {
        super({ title: deviceLabel });
        this.dialog.classList.add('connect-modal');
        // Which device this stream is, for a stream link entered again while it is open (#995).
        this.dialog.dataset['udid'] = params.udid;

        const bounds = videoSettings.bounds;
        const maxDim = bounds ? Math.max(bounds.width, bounds.height) : 0;
        const maxSize = maxDim > 0 ? maxDim : undefined;

        const codec = normalizeCodec(params.videoCodec);

        this.handle = startStream(this.bodyEl, params.udid, {
            host: params.hostname || undefined,
            port: params.port || undefined,
            secure: params.secure || undefined,
            pathname: params.pathname || undefined,
            codec,
            encoder: params.encoderName,
            bitrate: videoSettings.bitrate || undefined,
            maxFps: videoSettings.maxFps || undefined,
            maxSize,
            // The dialog's advanced settings: dropping these let the viewport
            // override the dialog's max size and pinned the i-frame interval at 2.
            fitToScreen,
            iFrameInterval: videoSettings.iFrameInterval || undefined,
            codecOptions: videoSettings.codecOptions || undefined,
            displayId: videoSettings.displayId || undefined,
            audio: params.audioEnabled,
            audioSource: params.audioSource,
            audioCodec: params.audioCodec as 'opus' | 'aac' | 'flac' | 'raw' | undefined,
            keyboard: true,
            deviceKind,
            onDisconnect: () => this.close(),
            onError: (err) => {
                console.error('[ConnectModal]', err);
                // Show the error inline for a few seconds so the user sees why the stream failed
                const errorEl = document.createElement('div');
                errorEl.className = 'connect-modal-error';
                errorEl.textContent = `stream failed: ${err.message}`;
                errorEl.style.cssText =
                    'padding: 24px; color: #f06c75; font-family: monospace; font-size: 14px; text-align: center;';
                this.bodyEl.innerHTML = '';
                this.bodyEl.appendChild(errorEl);
                // Close after 4s (long enough to read, short enough not to feel stuck)
                this.closeAfter(4000);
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
        const apply = (): void => {
            const frame = this.dialog.querySelector('.modal-frame') as HTMLElement | null;
            const canvas = this.bodyEl.querySelector('canvas.video-layer') as HTMLCanvasElement | null;
            const toolbar = this.bodyEl.querySelector('.control-buttons-list') as HTMLElement | null;
            if (!frame || !canvas || !toolbar) return;
            const width = canvas.clientWidth + toolbar.clientWidth;
            if (width > 0) {
                frame.style.width = `${width}px`;
            }
        };

        apply();
        if (typeof MutationObserver === 'undefined') return;
        this.findStreamObserver = new MutationObserver(() => {
            const canvas = this.bodyEl.querySelector('canvas.video-layer');
            if (!canvas) return;
            this.findStreamObserver?.disconnect();
            this.findStreamObserver = undefined;
            apply();
            if (typeof ResizeObserver === 'undefined') return;
            this.fitObserver = new ResizeObserver(apply);
            this.fitObserver.observe(canvas);
            const toolbar = this.bodyEl.querySelector('.control-buttons-list');
            if (toolbar) this.fitObserver.observe(toolbar);
        });
        this.findStreamObserver.observe(this.bodyEl, { childList: true, subtree: true });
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
