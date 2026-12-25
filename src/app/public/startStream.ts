import { ACTION } from '../../common/Action';
import type { ParamsStreamScrcpy } from '../../types/ParamsStreamScrcpy';
import type { SavedVideo } from '../googDevice/client/codecSelection';
import { StreamClientScrcpy } from '../googDevice/client/StreamClientScrcpy';
import Size from '../Size';
import VideoSettings from '../VideoSettings';
import type { StartStreamOptions, StreamHandle, StreamInfo } from './types';

/**
 * Public facade over StreamClientScrcpy for programmatic stream control.
 *
 * Usage:
 *   const handle = startStream(containerEl, 'device-serial', { codec: 'h265' });
 *   handle.stop();
 */

const ACTIVE_STREAM_ATTR = 'data-ws-scrcpy-active';

/** Streams that ended by themselves and still have their view in the container: how to take it down. */
const endedStreams = new WeakMap<HTMLElement, () => void>();

// Optional async hooks that Task 3 will add to StreamClientScrcpy. We assign
// them here defensively so the API contract is future-proof; they are no-ops
// on the current StreamClientScrcpy instance until Task 3 wires them in.
interface StreamClientInstanceHooks {
    onMetadataReceived?: (info: StreamInfo) => void;
    onErrorReceived?: (err: Error) => void;
    onReviveRequested?: () => boolean;
}

/**
 * What the app's own stream window passes on top of the public options. Kept
 * out of `StartStreamOptions`, which ships to library users: what is saved for
 * a device is this app's concern, and their streams never look at it.
 */
export interface DeviceStreamOptions extends StartStreamOptions {
    savedVideo?: SavedVideo | undefined;
}

export function startStream(container: HTMLElement, deviceId: string, options: StartStreamOptions = {}): StreamHandle {
    if (!deviceId || typeof deviceId !== 'string') {
        throw new Error('startStream: deviceId is required');
    }
    if (container.hasAttribute(ACTIVE_STREAM_ATTR)) {
        throw new Error('startStream: container already has an active stream; call stop() first');
    }
    // A stream that ended by itself leaves its last picture up until now.
    const takeDownEnded = endedStreams.get(container);
    endedStreams.delete(container);
    takeDownEnded?.();
    container.setAttribute(ACTIVE_STREAM_ATTR, '1');

    let isConnected = false;
    let stopFn: (() => void) | undefined;
    // This stream unmarks the container only while the mark is its own: later
    // it can belong to the next stream, which an old handle, or an old socket's
    // late close, must not touch.
    let ownsContainer = true;
    const release = () => {
        if (!ownsContainer) return false;
        ownsContainer = false;
        container.removeAttribute(ACTIVE_STREAM_ATTR);
        return true;
    };
    /** The stream ended without stop(): free the container before the caller hears of it. */
    const endedByItself = () => {
        isConnected = false;
        if (release() && stopFn) endedStreams.set(container, stopFn);
    };
    /** Refresh wants to connect the ended stream again: take the container back, unless it is taken. */
    const revive = () => {
        if (ownsContainer) return true;
        if (container.hasAttribute(ACTIVE_STREAM_ATTR)) return false;
        endedStreams.delete(container);
        container.setAttribute(ACTIVE_STREAM_ATTR, '1');
        ownsContainer = true;
        return true;
    };

    const codecMap: Record<NonNullable<StartStreamOptions['codec']>, string> = {
        h264: 'h264',
        h265: 'h265',
        av1: 'av1',
        vp8: 'vp8',
        vp9: 'vp9',
    };
    const videoCodec = options.codec ? codecMap[options.codec] : undefined;
    const { savedVideo } = options as DeviceStreamOptions;

    // Fit to screen off needs a max size to mean anything. Without one, scrcpy
    // would stream at native size (3840x2160 on a 4K TV), which no caller asks
    // for on purpose: the config dialog saves fit off with blank max width and
    // height, and the card's connect link reads fit off for any device with no
    // saved settings. Both were sized to the viewport before #981, so keep that.
    const fitToScreen = (options.fitToScreen ?? true) || !options.maxSize;

    // Build the params object. The video knobs (bitrate, maxFps, maxSize,
    // iFrameInterval, codecOptions, displayId) do NOT belong on
    // ParamsStreamScrcpy — they live on VideoSettings, which StreamClientScrcpy
    // reads via player.getVideoSettings() when assembling the stream URL
    // (see buildStreamUrl). So we pass them via the 4th arg of
    // StreamClientScrcpy.start() rather than sneaking them onto params.
    const params: ParamsStreamScrcpy = {
        action: ACTION.STREAM_SCRCPY,
        udid: deviceId,
        player: 'webcodecs',
        hostname: options.host ?? '',
        port: options.port ?? 0,
        secure: options.secure ?? false,
        pathname: options.pathname ?? '',
        fitToScreen,
        ...(options.keyboard !== undefined ? { keyboard: options.keyboard } : {}),
        ...(videoCodec !== undefined ? { videoCodec } : {}),
        ...(options.encoder !== undefined ? { encoderName: options.encoder } : {}),
        ...(savedVideo !== undefined ? { savedVideo } : {}),
        ...(typeof options.audio === 'boolean' ? { audioEnabled: options.audio } : {}),
        ...(options.audioSource !== undefined ? { audioSource: options.audioSource } : {}),
        ...(options.audioCodec !== undefined ? { audioCodec: options.audioCodec } : {}),
        ...(options.stayAwake === true ? { stayAwake: true } : {}),
    };

    // Only build a VideoSettings when the caller actually provided one of the
    // relevant knobs; otherwise pass undefined and let StreamClientScrcpy fall
    // back to the player's default (WebCodecsPlayer.preferredVideoSettings).
    let videoSettings: VideoSettings | undefined;
    if (
        options.bitrate !== undefined ||
        options.maxFps !== undefined ||
        options.maxSize !== undefined ||
        options.iFrameInterval !== undefined ||
        options.codecOptions !== undefined ||
        options.displayId !== undefined
    ) {
        videoSettings = new VideoSettings({
            bitrate: options.bitrate ?? 8000000,
            maxFps: options.maxFps ?? 15,
            iFrameInterval: options.iFrameInterval ?? 2,
            bounds: options.maxSize !== undefined ? new Size(options.maxSize, options.maxSize) : new Size(0, 0),
            sendFrameMeta: false,
            lockedVideoOrientation: -1,
            displayId: options.displayId,
            codecOptions: options.codecOptions,
        });
    }

    try {
        const { instance, stop } = StreamClientScrcpy.start(
            params,
            undefined,
            fitToScreen,
            videoSettings,
            container,
            () => {
                endedByItself();
                options.onDisconnect?.();
            },
            options.deviceKind,
        );
        const stopThis = () => {
            stop();
            release();
            if (endedStreams.get(container) === stopThis) endedStreams.delete(container);
        };
        stopFn = stopThis;
        // Task 3 will make these hooks functional on StreamClientScrcpy.
        // Until then, these assignments silently create inert properties on
        // the instance — no runtime error.
        const hooked = instance as unknown as StreamClientInstanceHooks;
        hooked.onMetadataReceived = (info: StreamInfo) => {
            isConnected = true;
            options.onConnect?.(info);
        };
        hooked.onErrorReceived = (err: Error) => {
            // A failed stream reports here INSTEAD of the disconnect callback
            // above, so it must clear the flag too.
            endedByItself();
            options.onError?.(err);
        };
        hooked.onReviveRequested = revive;
    } catch (err) {
        release();
        // A start failure is reported through onError only, and the caller
        // still gets a handle (isConnected false, stop() a no-op). Rethrowing
        // here reported the one failure twice.
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
    }

    let stopped = false;
    return {
        stop(): void {
            if (stopped) return;
            stopped = true;
            stopFn?.();
        },
        get isConnected() {
            return isConnected;
        },
        get deviceId() {
            return deviceId;
        },
    };
}
