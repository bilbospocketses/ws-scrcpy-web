import type { ParamsStreamScrcpy } from '../../../types/ParamsStreamScrcpy';
import type { BasePlayer } from '../../player/BasePlayer';
import { type DeviceStreamOptions, startStream } from '../../public/startStream';
import type { StartStreamOptions, StreamHandle } from '../../public/types';
import { Modal } from '../../ui/Modal';
import type VideoSettings from '../../VideoSettings';

export class ConnectModal extends Modal {
    private handle?: StreamHandle | undefined;

    constructor(
        params: ParamsStreamScrcpy,
        _player: BasePlayer,
        fitToScreen: boolean,
        videoSettings: VideoSettings,
        deviceLabel: string,
        deviceKind?: 'phone' | 'tablet' | 'tv',
        /** Why the stream cannot be started: shown like any failed stream, and nothing is started. */
        failure?: Error,
    ) {
        super({ title: deviceLabel });
        this.dialog.classList.add('connect-modal');
        // The title is cut short when the stream is narrower than the device name (modal.css).
        const title = this.dialog.querySelector<HTMLElement>('.modal-title');
        if (title) title.title = deviceLabel;
        // Which device this stream is, for a stream link entered again while it is open (#995).
        this.dialog.dataset['udid'] = params.udid;

        const bounds = videoSettings.bounds;
        const maxDim = bounds ? Math.max(bounds.width, bounds.height) : 0;
        const maxSize = maxDim > 0 ? maxDim : undefined;

        const codec = normalizeCodec(params.videoCodec);

        const options: DeviceStreamOptions = {
            host: params.hostname || undefined,
            port: params.port || undefined,
            secure: params.secure || undefined,
            pathname: params.pathname || undefined,
            codec,
            encoder: params.encoderName,
            savedVideo: params.savedVideo,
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
            stayAwake: params.stayAwake,
            keyboard: true,
            deviceKind,
            onDisconnect: () => this.close(),
            onError: (err) => this.showFailure(err),
        };
        if (failure) {
            this.showFailure(failure);
            return;
        }
        this.handle = startStream(this.bodyEl, params.udid, options);
    }

    private showFailure(err: Error): void {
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
        this.handle?.stop();
        this.handle = undefined;
    }
}

function normalizeCodec(codec: string | undefined): StartStreamOptions['codec'] {
    if (codec === 'h264' || codec === 'h265' || codec === 'av1' || codec === 'vp8' || codec === 'vp9') return codec;
    return undefined;
}
