import { ACTION } from '../../../common/Action';
import { ControlCenterCommand } from '../../../common/ControlCenterCommand';
import { applyStreamParams } from '../../../common/StreamUrlParams';
import type GoogDeviceDescriptor from '../../../types/GoogDeviceDescriptor';
import type { ParamsDeviceTracker } from '../../../types/ParamsDeviceTracker';
import type { ParamsStreamScrcpy } from '../../../types/ParamsStreamScrcpy';
import { Attribute } from '../../Attribute';
import { AudioPlayer } from '../../audio/AudioPlayer';
import { BaseClient } from '../../client/BaseClient';
import { settingsService } from '../../client/SettingsService';
import { CommandControlMessage } from '../../controlMessage/CommandControlMessage';
import { ControlMessage } from '../../controlMessage/ControlMessage';
import type { KeyCodeControlMessage } from '../../controlMessage/KeyCodeControlMessage';
import { TextControlMessage } from '../../controlMessage/TextControlMessage';
import type { DisplayInfo } from '../../DisplayInfo';
import {
    FeaturedInteractionHandler,
    type InteractionHandlerListener,
} from '../../interactionHandler/FeaturedInteractionHandler';
import { BasePlayer, type PlayerClass } from '../../player/BasePlayer';
import type { WebCodecsPlayer } from '../../player/WebCodecsPlayer';
import { probeDecodeSupport } from '../../player/webCodecsConfig';
import { ScrcpyDemuxer, type SessionMetadata } from '../../ScrcpyDemuxer';
import Size from '../../Size';
import Util from '../../Util';
import { html } from '../../ui/HtmlTag';
import VideoSettings from '../../VideoSettings';
import DeviceMessage from '../DeviceMessage';
import { keyEvents } from '../injectText';
import { type KeyEventListener, KeyInputHandler } from '../KeyInputHandler';
import {
    isShortText,
    SHORT_TEXT_KEY_EVENTS,
    ShortTexts,
    type TypeTextOptions,
    type TypeTextResult,
    typeText,
} from '../textTyping';
import { GoogToolBox } from '../toolbox/GoogToolBox';
import { UhidKeyboardHandler } from '../UhidKeyboardHandler';
import { UhidManager } from '../UhidManager';
import { UhidMouseHandler } from '../UhidMouseHandler';
import { ClipboardCopyPrompt } from './ClipboardCopyPrompt';
import { ConfigureScrcpy } from './ConfigureScrcpy';
import {
    type CodecChoice,
    chooseCodec,
    chooseCodecWithoutProbe,
    resolveSavedChoice,
    type SavedVideo,
} from './codecSelection';
import { DeviceTracker } from './DeviceTracker';
import { RollingWindow } from './RollingWindow';
import { SendTextModal } from './SendTextModal';

type StartParams = {
    udid: string;
    playerName?: string | undefined;
    player?: BasePlayer | undefined;
    fitToScreen?: boolean | undefined;
    videoSettings?: VideoSettings | undefined;
    deviceKind?: 'phone' | 'tablet' | 'tv' | undefined;
};

const TAG = '[StreamClientScrcpy]';

/**
 * Average encoded frame size below which there is almost certainly no picture.
 * A black screen measured 13 bytes per frame on a Pixel 10a against 30-50KB
 * once unlocked, so even a still photo sits far above this.
 */
export const NO_PICTURE_FRAME_BYTES = 1000;

/**
 * Whether the stream appears to have stopped showing anything, which is the cue
 * to ask the device whether its keyguard is up.
 *
 * Two independent conditions, because one alone is not enough:
 *
 * - **Relative** catches a stream that *becomes* static, i.e. the phone locking
 *   part-way through a session.
 * - **Absolute** catches one that starts that way. Connecting to an
 *   already-locked phone builds the baseline out of black frames, so nothing
 *   can ever look small relative to it — that is exactly what a reconnect onto
 *   a locked phone does, and the case that left issue #498's reporter staring
 *   at black with no explanation.
 *
 * Being liberal here is safe: crossing the line only prompts a question to the
 * device, and the banner is driven by its answer rather than by this guess.
 */
export function looksLikeNoPicture(averageFrameBytes: number, baselineFrameBytes: number): boolean {
    const relativeDrop = baselineFrameBytes > 0 && averageFrameBytes < baselineFrameBytes * 0.1;
    return relativeDrop || averageFrameBytes < NO_PICTURE_FRAME_BYTES;
}

/**
 * Close codes that end a stream normally: 1000 normal closure, 1001 going away
 * (tab close/refresh), 1005 no code given — the server's own release on a
 * normal end closes without a code. Every other code is a failure, including
 * the server's 4xxx application codes (4005: the session failed, with the
 * reason) and 1006 (the connection dropped without a close frame).
 */
const NORMAL_CLOSE_CODES: ReadonlySet<number> = new Set([1000, 1001, 1005]);

/**
 * The error a closed stream socket stands for, or undefined for a normal end.
 * Close codes are the only signal for an async stream failure: ScrcpyDemuxer's
 * `ws.onerror` is a no-op.
 */
export function streamFailureFromClose(ev?: Pick<CloseEvent, 'code' | 'reason'>): Error | undefined {
    if (!ev || NORMAL_CLOSE_CODES.has(ev.code)) return undefined;
    return new Error(ev.reason || `WebSocket closed with code ${ev.code}`);
}

async function browserSupportsCodec(codec: string): Promise<boolean> {
    // An unanswerable probe (no WebCodecs API) resolves to false so the caller
    // exhausts its preference loop and falls through to its plain h264 default,
    // rather than committing to a codec we have even less reason to believe in.
    // A definite `false` is honoured for every codec, H.264 included — see
    // probeDecodeSupport and issue #498.
    return (await probeDecodeSupport(codec)) ?? false;
}

/** The codec a caller names, or h264 when this browser cannot decode it. */
async function decodableOrH264(choice: CodecChoice): Promise<CodecChoice> {
    if (await browserSupportsCodec(choice.videoCodec)) return choice;
    console.warn(TAG, `Requested codec "${choice.videoCodec}" is not supported by this browser, falling back to h264`);
    return { videoCodec: 'h264' };
}

/**
 * Whether what is saved for the device can be used here. It may have been saved
 * in another browser; one that cannot decode it picks for itself.
 */
async function decodableSaved(saved: CodecChoice | undefined): Promise<CodecChoice | undefined> {
    if (!saved || (await browserSupportsCodec(saved.videoCodec))) return saved;
    console.warn(TAG, `Saved codec "${saved.videoCodec}" is not supported by this browser, picking another`);
    return undefined;
}

async function detectBestCodecAndEncoder(
    udid: string,
    params: { hostname?: string | undefined; port?: number | undefined; secure?: boolean | undefined },
    savedVideo: SavedVideo | undefined,
): Promise<CodecChoice> {
    // 1. Probe the device for available encoders
    let videoEncoders: string[] = [];
    try {
        const { DeviceProbeClient } = await import('../../client/DeviceProbeClient');
        const probe = await DeviceProbeClient.probe(udid, {
            hostname: params.hostname || window.location.hostname,
            port: params.port || Number.parseInt(window.location.port, 10) || 80,
            secure: params.secure || false,
        });
        videoEncoders = probe.videoEncoders;
        console.log(TAG, `Probe returned encoders: ${videoEncoders.join(', ')}`);
    } catch (err) {
        const message = (err as Error).message;
        const saved = await decodableSaved(resolveSavedChoice(savedVideo, undefined));
        if (saved) {
            console.warn(TAG, 'Device probe failed, using the saved codec without an encoder name:', message);
            return saved;
        }
        console.warn(TAG, 'Device probe failed, falling back to browser-only detection:', message);
        return chooseCodecWithoutProbe(browserSupportsCodec, (message) => console.log(TAG, message));
    }

    // 2. What is saved for the device comes first, as far as the device still
    //    has it and this browser can decode it.
    const saved = await decodableSaved(resolveSavedChoice(savedVideo, videoEncoders));
    if (saved) return saved;

    // 3. Walk the preference order for a codec the device can encode and the
    //    browser can decode, and pick the best encoder for it.
    return chooseCodec(videoEncoders, browserSupportsCodec, (message) => console.log(TAG, message));
}

export class StreamClientScrcpy
    extends BaseClient<ParamsStreamScrcpy, never>
    implements KeyEventListener, InteractionHandlerListener
{
    public static ACTION = 'stream';
    private static players: Map<string, PlayerClass> = new Map<string, PlayerClass>();

    private controlButtons?: HTMLElement | undefined;
    private toolBox?: GoogToolBox | undefined;
    private deviceName = '';
    private touchHandler?: FeaturedInteractionHandler | undefined;
    private uhidManager?: UhidManager | undefined;
    private uhidKeyboard?: UhidKeyboardHandler | undefined;
    private uhidMouse?: UhidMouseHandler | undefined;
    private player?: BasePlayer | undefined;
    private fitToScreen?: boolean | undefined;
    private demuxer?: ScrcpyDemuxer | undefined;
    private audioPlayer?: AudioPlayer | undefined;
    // Fixed 30-frame rolling window with an O(1) running average — replaces the
    // per-frame shift()/reduce() churn on the video hot path. `frameSampleCount`
    // tracks how many frames we have observed (for the initial baseline build).
    private static readonly FRAME_WINDOW_SIZE = 30;
    private frameSizes = new RollingWindow(StreamClientScrcpy.FRAME_WINDOW_SIZE);
    private frameSampleCount = 0;
    private baselineFrameSize = 0;
    private degradationCount = 0;
    /** Banner shown over the video while the device reports its keyguard is up. */
    private lockedNotice?: HTMLElement | undefined;
    /** Offers the device clipboard for a click when the browser refuses to write it unprompted. */
    private readonly clipboardPrompt = new ClipboardCopyPrompt();
    private lastLockCheckTime = 0;
    /** Each check is an adb round trip, so do not ask more often than this. */
    private static readonly LOCK_CHECK_INTERVAL_MS = 5000;
    private stopFn?: (() => void) | undefined;
    /** The open "send text" dialog. It belongs to the stream, so it closes with it. */
    private sendTextModal?: SendTextModal | undefined;
    /**
     * Whether the server passes control messages on. It drops them until its
     * control socket to the device is up, and the metadata is the first thing it
     * sends after that, seconds after the WebSocket opened.
     */
    private takesControl = false;
    /** Whether the server on the connection of the moment types long texts. */
    private typesLongText = false;
    /** Whether it knows the TEXT channel at all. One that types no long text here may still know of another viewer's. */
    private answersOnText = false;
    private readonly shortTexts = new ShortTexts(
        (text) => {
            if (!this.takesControl) throw new Error('the connection was lost');
            this.sendMessage(new TextControlMessage(text));
        },
        // An older server would never answer.
        async () => this.answersOnText && !!(await this.demuxer?.isDeviceBusy()),
    );

    /** Public hook — fires after session metadata is parsed. Used by the public startStream API. */
    public onMetadataReceived?: ((info: { codec: string; encoder: string; resolution: string }) => void) | undefined;

    /** Public hook — fires on async stream errors (WebSocket refused, probe failure, etc.). */
    public onErrorReceived?: ((err: Error) => void) | undefined;

    /**
     * Asked before Refresh connects a stream that has ended again. False when its
     * place on the page belongs to another stream by now, and Refresh must do nothing.
     */
    public onReviveRequested?: (() => boolean) | undefined;

    public static registerPlayer(playerClass: PlayerClass): void {
        if (playerClass.isSupported()) {
            this.players.set(playerClass.playerFullName, playerClass);
        }
    }

    public static getPlayers(): PlayerClass[] {
        return Array.from(this.players.values());
    }

    private static getPlayerClass(playerName: string): PlayerClass | undefined {
        for (const value of StreamClientScrcpy.players.values()) {
            if (value.playerFullName === playerName || value.playerCodeName === playerName) {
                return value;
            }
        }
        return;
    }

    public static createPlayer(playerName: string, udid: string, displayInfo?: DisplayInfo): BasePlayer | undefined {
        const playerClass = this.getPlayerClass(playerName);
        if (!playerClass) return;
        return new playerClass(udid, displayInfo);
    }

    public static getFitToScreen(playerName: string, udid: string, displayInfo?: DisplayInfo): boolean {
        const playerClass = this.getPlayerClass(playerName);
        if (!playerClass) return false;
        return playerClass.getFitToScreenStatus(udid, displayInfo);
    }

    public static start(
        query: URLSearchParams | ParamsStreamScrcpy,
        player?: BasePlayer,
        fitToScreen?: boolean,
        videoSettings?: VideoSettings,
        container?: HTMLElement,
        onDisconnect?: () => void,
        deviceKind?: 'phone' | 'tablet' | 'tv',
    ): { instance: StreamClientScrcpy; stop: () => void } {
        const params = query instanceof URLSearchParams ? StreamClientScrcpy.parseParameters(query) : query;
        const instance = new StreamClientScrcpy(
            params,
            player,
            fitToScreen,
            videoSettings,
            container,
            onDisconnect,
            deviceKind,
        );
        return { instance, stop: () => instance.stopStream() };
    }

    protected constructor(
        params: ParamsStreamScrcpy,
        player?: BasePlayer,
        fitToScreen?: boolean,
        videoSettings?: VideoSettings,
        private readonly container?: HTMLElement,
        private readonly onDisconnectCallback?: () => void,
        deviceKind?: 'phone' | 'tablet' | 'tv',
    ) {
        super(params);
        const { udid, player: playerName } = this.params;
        this.keyboardWanted = params.keyboard ?? true;
        this.startStream({
            udid,
            player,
            playerName,
            fitToScreen: fitToScreen ?? params.fitToScreen,
            videoSettings,
            deviceKind,
        }).catch((err: unknown) => this.onStartFailed(err));
    }

    /**
     * startStream gave up before there was a socket: take down what it had put
     * on the page, then report it once, the way a failed socket is reported
     * (onDisconnected).
     */
    private onStartFailed(err: unknown): void {
        if (this.isStopping) return;
        const failure = err instanceof Error ? err : new Error(String(err));
        console.error(TAG, 'Stream did not start:', failure);
        try {
            this.stopStream();
        } catch (stopError) {
            // A player that was never set up may not stop; the failure is still reported.
            console.error(TAG, 'Could not take the stream down cleanly:', stopError);
        }
        if (this.onErrorReceived) {
            this.onErrorReceived(failure);
        } else {
            this.onDisconnectCallback?.();
        }
    }

    public static override parseParameters(params: URLSearchParams): ParamsStreamScrcpy {
        const typedParams = super.parseParameters(params);
        const { action } = typedParams;
        if (action !== ACTION.STREAM_SCRCPY) {
            throw Error('Incorrect action');
        }
        return {
            ...typedParams,
            action,
            player: Util.parseString(params, 'player', true),
            udid: Util.parseString(params, 'udid', true),
        };
    }

    private buildStreamUrl(): string {
        const { hostname, port, secure } = this.params;
        const protocol = secure ? 'wss' : 'ws';
        const host = hostname || window.location.hostname;
        const p = port || Number.parseInt(window.location.port, 10) || (secure ? 443 : 80);
        const url = new URL(`${protocol}://${host}:${p}/`);
        const vs = this.player?.getVideoSettings();
        applyStreamParams(
            url,
            {
                udid: this.params.udid,
                videoCodec: this.params.videoCodec,
                audioCodec: this.params.audioCodec,
                audioEnabled: this.params.audioEnabled,
                audioSource: this.params.audioSource,
                encoderName: this.params.encoderName,
                stayAwake: this.params.stayAwake,
            },
            vs
                ? {
                      bitrate: vs.bitrate,
                      maxFps: vs.maxFps,
                      bounds: vs.bounds ? { width: vs.bounds.width, height: vs.bounds.height } : undefined,
                      displayId: vs.displayId,
                      iFrameInterval: vs.iFrameInterval,
                      codecOptions: vs.codecOptions,
                  }
                : undefined,
        );
        return url.toString();
    }

    public OnDeviceMessage = (data: Uint8Array): void => {
        const message = DeviceMessage.fromRaw(data);
        if (message.type === DeviceMessage.TYPE_CLIPBOARD) {
            const text = message.getText();
            if (text) this.clipboardPrompt.deliver(text);
        }
    };

    public onVideoFrame = (data: Uint8Array, pts: bigint, isConfig: boolean, isKeyframe: boolean): void => {
        if (!this.player) return;
        const STATE = BasePlayer.STATE;
        if (this.player.getState() === STATE['PAUSED']) {
            this.player.play();
        }
        if (this.player.getState() === STATE['PLAYING']) {
            (this.player as WebCodecsPlayer).pushVideoFrame(data, pts, isConfig, isKeyframe);
        }

        // Track frame sizes for degradation detection (skip config frames)
        if (!isConfig && data.length > 0) {
            this.frameSizes.push(data.length);
            this.frameSampleCount++;
            // Build baseline from first 30 frames (window is full at this point)
            if (this.frameSampleCount === StreamClientScrcpy.FRAME_WINDOW_SIZE) {
                this.baselineFrameSize = this.frameSizes.average();
            }
            // Once past the baseline window, evaluate degradation each frame.
            // The window evicts the oldest sample in O(1) on every push above.
            if (this.frameSampleCount > StreamClientScrcpy.FRAME_WINDOW_SIZE) {
                this.checkForDegradation();
            }
        }
    };

    public onAudioFrame = (data: Uint8Array, pts: bigint, isConfig: boolean): void => {
        this.audioPlayer?.pushFrame(data, pts, isConfig);
    };

    public onMetadata = (meta: SessionMetadata): void => {
        this.typesLongText = meta.typesLongText === true;
        this.answersOnText = meta.typesLongText !== undefined;
        if (!this.isStopping) this.setTakesControl(true);
        this.deviceName = meta.deviceName;
        console.log(
            TAG,
            `Connected: ${meta.deviceName} ${meta.screenWidth}x${meta.screenHeight} video=${meta.videoCodec} audio=${meta.audioCodec}`,
        );

        // Not for one that arrives after a stop.
        if (this.link !== 'none') this.applyInput('ready');

        // Pass metadata dimensions to player as fallback (AV1 config doesn't include dimensions)
        if (this.player && 'setMetadataSize' in this.player) {
            (this.player as any).setMetadataSize(meta.screenWidth, meta.screenHeight);
        }

        // Pass session info for quality stats overlay
        if (this.player) {
            this.player.setSessionInfo(meta.videoCodec, meta.audioCodec, meta.videoEncoder || this.params.encoderName);
        }

        // Public hook — fire after session metadata is parsed. Mirrors the
        // fields used by the stats overlay above so there is a single source
        // of truth for codec/encoder/resolution.
        this.onMetadataReceived?.({
            codec: meta.videoCodec ?? '',
            encoder: meta.videoEncoder ?? this.params.encoderName ?? '',
            resolution: `${meta.screenWidth ?? 0}x${meta.screenHeight ?? 0}`,
        });

        if (meta.audioCodec !== 'disabled' && meta.audioCodec !== 'error') {
            this.audioPlayer = new AudioPlayer(meta.audioCodec);
            this.audioPlayer.start().catch((err) => {
                console.error(TAG, 'Failed to start audio:', err.message);
            });
        }
    };

    /**
     * The device rotated, or the capture was resized mid-stream (item 24).
     *
     * Note what this deliberately does NOT do: it touches neither the audio
     * pipeline nor the session-info overlay. That is the whole reason a rotation
     * travels on its own channel instead of as a re-sent METADATA — `onMetadata`
     * above constructs an AudioPlayer, so routing rotations through it would
     * build a new one every time the user turned the phone.
     */
    private onSessionChange = (change: { width: number; height: number }): void => {
        console.log(TAG, `Session resized: ${change.width}x${change.height}`);
        if (this.player && 'onSourceResize' in this.player) {
            (this.player as unknown as { onSourceResize(w: number, h: number): void }).onSourceResize(
                change.width,
                change.height,
            );
        }
    };

    private isRefreshing = false;
    /** Set once, by a stop, and never cleared: an instance runs one stream. */
    private isStopping = false;
    /** The connection has ended and Refresh has not made a new one: the last picture may still be up. */
    private hasEnded = false;
    /**
     * How far the connection is, for input: 'open' from its socket on, 'ready'
     * once its metadata is in and the server passes control messages on.
     */
    private link: 'none' | 'open' | 'ready' = 'none';
    /** What the toolbar's controls ask for, whatever the connection does. See applyInput. */
    public keyboardWanted = true;
    private uhidWanted = false;
    private dpadMode = true;

    public onDisconnected = (ev?: CloseEvent): void => {
        // Decide failure-vs-normal FIRST, before any callback runs. The
        // disconnect callback closes the connect modal, closing the modal stops
        // the stream, and stopping sets isStopping — so a check made after it
        // always read "the user stopped it" and no failure was ever reported
        // (smoke row 8.27). A user-initiated stop is never a failure.
        const failure = this.isStopping ? undefined : streamFailureFromClose(ev);
        this.audioPlayer?.stop();
        // Drop the reference the way refreshStream does. The session is over,
        // every remaining use site is optional-chained, and a live reference
        // is what let a user-initiated stop reach AudioPlayer.stop() twice.
        this.audioPlayer = undefined;
        // Don't destroy touch handler during refresh — refreshStream manages it,
        // and a refresh is not the end of the session, so report nothing.
        if (this.isRefreshing) return;
        this.setTakesControl(false);
        // Before the callbacks: the page may never call stop(), and an ended stream
        // that kept listening would swallow every key pressed on it.
        this.hasEnded = true;
        this.applyInput('none');
        // Exactly one of the two. Without an error hook the end still has to be
        // reported, so a failure falls back to the disconnect callback.
        if (failure && this.onErrorReceived) {
            this.onErrorReceived(failure);
        } else {
            this.onDisconnectCallback?.();
        }
    };

    public async startStream({
        udid,
        player,
        playerName,
        videoSettings,
        fitToScreen,
        deviceKind,
    }: StartParams): Promise<void> {
        if (!udid) {
            throw Error(`Invalid udid value: "${udid}"`);
        }

        // Hydrate the per-device cache before any sync video reads below (player
        // ctor read and getFitToScreen call). The hydrateDevice is once-guarded so
        // this is a cheap no-op on the modal flow (already hydrated by
        // ConfigureScrcpy.init / DeviceTracker handler) and self-sufficient on a
        // direct deep-link where no modal precedes startStream.
        try {
            await settingsService.hydrateDevice(udid);
        } catch (err) {
            if (this.isStopping) return;
            throw err;
        }
        // Stopped before there was anything on the page to take down.
        if (this.isStopping) return;

        this.fitToScreen = fitToScreen;
        if (!player) {
            if (typeof playerName !== 'string') {
                throw Error('Must provide BasePlayer instance or playerName');
            }
            const p = StreamClientScrcpy.createPlayer(playerName, udid);
            if (!p) {
                throw Error(`Unsupported player: "${playerName}"`);
            }
            if (typeof fitToScreen !== 'boolean') {
                fitToScreen = StreamClientScrcpy.getFitToScreen(playerName, udid);
            }
            player = p;
        }
        this.player = player;

        // A stalled decoder can only resynchronise on a keyframe, and keyframes
        // are scarce for every codec — h264 measured 1 in 307 frames over 24s,
        // the others 2 apiece. So if one is missed there is nothing to recover
        // on until we ask for another.
        player.on('video-stalled', ({ codec, reason }) => {
            console.log(TAG, `video stalled (codec=${codec}, reason=${reason}); requesting a keyframe`);
            this.demuxer?.sendControl(new CommandControlMessage(ControlMessage.TYPE_RESET_VIDEO));
        });

        if (!videoSettings) {
            videoSettings = player.getVideoSettings();
        }

        // Resume audio on first user interaction (autoplay policy). Declared
        // ahead of stop(), which removes it however far the start has come.
        const resumeAudio = () => {
            this.audioPlayer?.resume();
            document.removeEventListener('click', resumeAudio);
            document.removeEventListener('keydown', resumeAudio);
        };

        const deviceView = document.createElement('div');
        deviceView.className = 'device-view';
        const stop = (ev?: string | Event) => {
            if (ev && ev instanceof Event && ev.type === 'error') {
                console.error(TAG, ev);
            }
            // Mark that the upcoming WebSocket close is user-initiated so
            // onDisconnected does not fire the public onErrorReceived hook.
            this.isStopping = true;
            const parent = deviceView.parentElement;
            if (parent) parent.removeChild(deviceView);
            this.setTakesControl(false);
            this.sendTextModal?.close();
            // Before the socket closes, so the release of any held key and the
            // removal of the virtual devices still reach the phone. Waiting for
            // the close event would also leave the page's keyboard taken until
            // then.
            this.applyInput('none');
            document.removeEventListener('click', resumeAudio);
            document.removeEventListener('keydown', resumeAudio);
            this.demuxer?.close();
            this.audioPlayer?.stop();
            this.audioPlayer = undefined;
            this.clipboardPrompt.dispose();
            // Last: a player that was never set up may throw here.
            if (this.player) this.player.stop();
        };

        this.stopFn = () => stop();

        const googToolBox = GoogToolBox.createToolBox(udid, player, this, deviceKind);
        this.toolBox = googToolBox;
        this.controlButtons = googToolBox.getHolderElement();
        deviceView.appendChild(this.controlButtons);
        const video = document.createElement('div');
        video.className = 'video';
        // Overlay for "this device is locked". Android refuses to capture the
        // keyguard, so the stream is genuinely black through no fault of ours —
        // without this the app looks broken (see issue #498).
        this.lockedNotice = document.createElement('div');
        this.lockedNotice.className = 'stream-locked-notice';
        this.lockedNotice.hidden = true;
        this.lockedNotice.textContent = 'device is locked — unlock it to see the screen';
        // The prompt goes first: ws-scrcpy.css moves the notice out of its way
        // with a `prompt ~ notice` sibling rule, which only looks forward.
        video.appendChild(this.clipboardPrompt.element);
        video.appendChild(this.lockedNotice);
        deviceView.appendChild(video);
        player.setParent(video);
        player.pause();

        const target = this.container ?? document.body;
        target.appendChild(deviceView);
        if (fitToScreen) {
            const newBounds = this.getMaxSize();
            if (newBounds) {
                videoSettings = new VideoSettings({
                    ...videoSettings.toJSON(),
                    bounds: newBounds,
                });
            }
        }
        player.setVideoSettings(videoSettings, !!fitToScreen, false);

        document.addEventListener('click', resumeAudio, { once: true });
        document.addEventListener('keydown', resumeAudio, { once: true });

        if (this.params.videoCodec) {
            // Caller supplied a codec — verify the browser can actually decode it
            const { videoCodec, encoderName } = this.params;
            const choice = await decodableOrH264({ videoCodec, encoderName });
            this.params.videoCodec = choice.videoCodec;
            this.params.encoderName = choice.encoderName;
        } else {
            // The saved codec + encoder (the card's connect button), or the
            // best ones for this device and browser
            try {
                const detected = await detectBestCodecAndEncoder(
                    udid,
                    {
                        hostname: this.params.hostname,
                        port: this.params.port,
                        secure: this.params.secure,
                    },
                    this.params.savedVideo,
                );
                this.params.videoCodec = detected.videoCodec;
                if (detected.encoderName) {
                    this.params.encoderName = detected.encoderName;
                }
            } catch (err) {
                if (this.isStopping) return;
                throw err;
            }
        }

        // The window can be closed while the probe is out. There was no socket
        // to close then, so opening one now would leave a stream nobody sees.
        if (this.isStopping) return;

        // Connect via ScrcpyDemuxer
        const streamUrl = this.buildStreamUrl();
        this.demuxer = new ScrcpyDemuxer(streamUrl);
        this.demuxer.onVideoFrame(this.onVideoFrame);
        this.demuxer.onAudioFrame(this.onAudioFrame);
        this.demuxer.onDeviceMessage(this.OnDeviceMessage);
        this.demuxer.onMetadata(this.onMetadata);
        this.demuxer.onSessionChange(this.onSessionChange);
        this.demuxer.onDisconnect(this.onDisconnected);

        this.applyInput('open');

        console.log(TAG, player.getName(), udid);
    }

    public stopStream(): void {
        // Here as well as in stopFn, which does not exist until startStream has
        // loaded the device's settings.
        this.isStopping = true;
        const stopFn = this.stopFn;
        this.stopFn = undefined;
        stopFn?.();
    }

    public sendMessage(message: ControlMessage): void {
        this.demuxer?.sendControl(message);
    }

    private setTakesControl(takesControl: boolean): void {
        this.takesControl = takesControl;
        this.toolBox?.setTakesControl(takesControl);
        this.sendTextModal?.setTakesControl(takesControl);
    }

    /** Open the "send text" dialog, unless there is no connection to send on. */
    public openSendText(): void {
        if (this.sendTextModal) return;
        if (!this.takesControl) {
            console.warn(TAG, 'not connected, so there is nowhere to send text');
            return;
        }
        // The dialog keeps every key on the page to itself, so a key held down now
        // would stay down on the device, and on the device of any other stream on
        // the page: its release would never get there. Hence all of them, not only
        // this stream's.
        const heldKeys = [...KeyInputHandler.releaseAll(), ...UhidKeyboardHandler.releaseAll()];
        this.sendTextModal = new SendTextModal({
            heldKeys,
            typesLongText: this.typesLongText,
            onSend: (text, options) => this.sendText(text, options),
            onClose: () => {
                this.sendTextModal = undefined;
            },
        });
    }

    /**
     * Type `text` on the device: a short one through scrcpy, a long one piece by
     * piece through the server. Always on the connection of the moment, so that a
     * text can go on after a refresh.
     */
    private async sendText(text: string, options: Omit<TypeTextOptions, 'send'>): Promise<TypeTextResult> {
        if (isShortText(text)) return this.shortTexts.send(text, options);
        if (!this.typesLongText) {
            // Never the short way instead: that is how a long text loses characters.
            const characters = SHORT_TEXT_KEY_EVENTS / keyEvents('A');
            const reason =
                `only short texts can be typed here, up to about ${characters} characters, fewer with accents. for a ` +
                'longer one, copy it, use the toolbar\'s "push host clipboard to device" button and paste on the device.';
            return { end: 'refused', sent: 0, reason };
        }
        return typeText(text, {
            ...options,
            send: (piece) => this.demuxer?.typeText(piece) ?? Promise.reject(new Error('not connected')),
            cancel: () => this.demuxer?.cancelText(),
        });
    }

    /**
     * Watch for the frames going very small, and find out why.
     *
     * This used to conclude "the stream has degraded" and force a reconnect.
     * That premise was wrong: small frames mean the *picture is not changing*,
     * which is a perfectly healthy stream of a static screen. The thresholds
     * had already been loosened twice (10s → 30s, 25% → 10%) chasing false
     * positives rather than questioning the idea.
     *
     * The dominant cause is a locked phone. Android will not let anything
     * capture the keyguard, so it hands scrcpy a black surface, which encodes
     * to almost nothing — measured at 13 bytes per frame against 30-50KB once
     * unlocked. Reconnecting could never have fixed that; it just interrupted
     * the video for a second and landed on the same black screen, repeatedly
     * and without explanation. Issue #498 spent days on it.
     *
     * So the small-frame signal is now a prompt to *ask the device* what is
     * going on, rather than a verdict about the stream.
     */
    private checkForDegradation(): void {
        if (this.frameSizes.count < 10) return;

        const avg = this.frameSizes.average();
        if (looksLikeNoPicture(avg, this.baselineFrameSize)) {
            this.degradationCount++;
            if (this.degradationCount >= 5) {
                this.degradationCount = 0;
                void this.refreshLockedNotice();
            }
        } else {
            this.degradationCount = 0;
            // Picture is moving again, so whatever it was has passed.
            this.setLockedNotice(false);
        }
    }

    /**
     * Ask the device whether its keyguard is up, and show or hide the notice.
     *
     * Throttled because it costs an adb round trip, and deliberately fails
     * quiet: if we cannot get an answer we say nothing rather than accusing a
     * working device of being locked.
     */
    private async refreshLockedNotice(): Promise<void> {
        const now = Date.now();
        if (now - this.lastLockCheckTime < StreamClientScrcpy.LOCK_CHECK_INTERVAL_MS) return;
        this.lastLockCheckTime = now;
        try {
            const response = await fetch(`/api/devices/screen-state?udid=${encodeURIComponent(this.params.udid)}`);
            if (!response.ok) return;
            const state = (await response.json()) as { awake?: boolean; locked?: boolean };
            this.setLockedNotice(state.locked === true);
        } catch {
            // Offline, server restarting, endpoint unavailable — stay silent.
        }
    }

    private setLockedNotice(locked: boolean): void {
        if (!this.lockedNotice) return;
        const alreadyCorrect = this.lockedNotice.hidden === !locked;
        if (alreadyCorrect) return;
        this.lockedNotice.hidden = !locked;
        if (locked) {
            console.log(TAG, 'device reports its keyguard is up; screen capture will be black until it is unlocked');
        }
    }

    public refreshStream(): void {
        // The toolbar is on the page before the first connection: until the
        // probe has answered there is no codec to reconnect with, and
        // startStream opens the socket itself. A stopped stream stays stopped.
        if (!this.demuxer) return;
        if (this.isStopping || (this.hasEnded && this.onReviveRequested?.() === false)) {
            console.warn(TAG, 'Not refreshing: this stream was stopped, or another one has started in its place');
            return;
        }
        console.log(TAG, 'Refreshing stream (reconnect for fresh keyframe)');
        this.frameSizes.clear();
        this.frameSampleCount = 0;
        this.baselineFrameSize = 0;
        this.degradationCount = 0;

        // Detach disconnect callback from old demuxer BEFORE closing it.
        // The old WebSocket's onclose fires asynchronously — if we just use
        // isRefreshing as a guard, it races: refreshStream() sets isRefreshing=false
        // synchronously, then the async onclose fires onDisconnected which sees
        // isRefreshing=false and destroys the touch handler.
        if (this.demuxer) {
            this.demuxer.onDisconnect(() => {});
            this.demuxer.onMetadata(() => {});
        }
        this.setTakesControl(false);
        // Held keys come up on the device, and the virtual devices go, while
        // this connection still carries it.
        this.applyInput('none');
        this.demuxer?.close();
        this.audioPlayer?.stop();
        this.audioPlayer = undefined;

        // Reset player state for fresh frames
        if (this.player) {
            this.player.stop();
            this.player.pause();
        }

        // Reconnect
        const streamUrl = this.buildStreamUrl();
        this.demuxer = new ScrcpyDemuxer(streamUrl);
        this.demuxer.onVideoFrame(this.onVideoFrame);
        this.demuxer.onAudioFrame(this.onAudioFrame);
        this.demuxer.onDeviceMessage(this.OnDeviceMessage);
        this.demuxer.onMetadata(this.onMetadata);
        this.demuxer.onSessionChange(this.onSessionChange);
        this.demuxer.onDisconnect(this.onDisconnected);
        this.hasEnded = false;
        this.applyInput('open');
    }

    public getDeviceName(): string {
        return this.deviceName;
    }

    /**
     * Attach the input the toolbar's boxes ask for to what the connection can
     * take. The one place that does: called for every step of a connection
     * (with its new state) and every change of a box.
     *
     * - From the socket on, UHID if its box is ticked, else touch and, if its
     *   box is ticked, the keyboard. Not only from the metadata on: F5 pressed
     *   while Refresh connects would reload the page.
     * - Without one, nothing: the page keeps every key, and the boxes stay as
     *   they are for the next connection.
     *
     * The virtual devices belong to the scrcpy-server of one connection, which
     * takes no message before its metadata. So they are created on each one.
     */
    private applyInput(link?: 'none' | 'open' | 'ready'): void {
        if (link) this.link = link;
        const uhid = this.link !== 'none' && this.uhidWanted;
        const injected = this.link !== 'none' && !this.uhidWanted;

        // Let go first, with whatever release that sends, and only then take over.
        if (!uhid) this.detachUhid();
        if (!injected) {
            this.touchHandler?.release();
            this.touchHandler = undefined;
        }
        if (injected && this.keyboardWanted) {
            KeyInputHandler.addEventListener(this);
        } else {
            KeyInputHandler.removeEventListener(this);
        }

        if (injected && this.player) this.setTouchListeners(this.player);
        if (uhid) {
            const isNew = !this.uhidManager;
            if (isNew) this.attachUhid();
            if (this.link === 'ready' && (isNew || link === 'ready')) this.uhidManager?.start();
        }
    }

    public setDpadMode(enabled: boolean): void {
        this.dpadMode = enabled;
        this.touchHandler?.setDpadMode(enabled);
    }

    public setHandleKeyboardEvents(enabled: boolean): void {
        this.keyboardWanted = enabled;
        this.applyInput();
    }

    public toggleUhid(enabled: boolean): void {
        this.uhidWanted = enabled;
        this.applyInput();
    }

    private attachUhid(): void {
        this.uhidManager = new UhidManager((msg) => this.sendMessage(msg));
        this.uhidKeyboard = new UhidKeyboardHandler(this.uhidManager);
        this.uhidKeyboard.attach();
        if (this.player) {
            this.uhidMouse = new UhidMouseHandler(this.uhidManager, this.player.getTouchableElement());
            this.uhidMouse.attach();
        }
    }

    /**
     * Give the keyboard and mouse back to the page and remove the virtual
     * devices from the phone. Does nothing when UHID input is off.
     */
    private detachUhid(): void {
        this.uhidKeyboard?.detach();
        this.uhidMouse?.detach();
        this.uhidManager?.stop();
        this.uhidKeyboard = undefined;
        this.uhidMouse = undefined;
        this.uhidManager = undefined;
    }

    public onKeyEvent(event: KeyCodeControlMessage): void {
        this.sendMessage(event);
    }

    public sendNewVideoSetting(videoSettings: VideoSettings): void {
        if (this.player) {
            this.player.setVideoSettings(videoSettings, !!this.fitToScreen, true);
        }
    }

    public getClientId(): number {
        return -1;
    }

    public getClientsCount(): number {
        return 1;
    }

    public getMaxSize(): Size | undefined {
        if (!this.controlButtons) return;
        // Use viewport dimensions, not this.container — at mount time, containers
        // inside fit-content parents (ConnectModal frame) haven't been sized yet
        // and would return 0. Viewport is stable and serves as the upper-bound
        // hint the encoder needs. CSS layout inside .video handles the
        // container-accurate display sizing.
        const width = (window.innerWidth - this.controlButtons.clientWidth) & ~15;
        const height = window.innerHeight & ~15;
        return new Size(width, height);
    }

    private setTouchListeners(player: BasePlayer): void {
        if (this.touchHandler) return;
        this.touchHandler = new FeaturedInteractionHandler(player, this);
        this.touchHandler.setDpadMode(this.dpadMode);
    }

    public static createEntryForDeviceList(
        descriptor: GoogDeviceDescriptor,
        blockClass: string,
        fullName: string,
        params: ParamsDeviceTracker,
    ): HTMLElement | DocumentFragment | undefined {
        const isConnected = descriptor.state === 'device';
        if (isConnected) {
            const configureButtonId = `configure_${Util.escapeUdid(descriptor.udid)}`;
            const e = html`<div class="stream ${blockClass}">
                <button
                    ${Attribute.UDID}="${descriptor.udid}"
                    ${Attribute.COMMAND}="${ControlCenterCommand.CONFIGURE_STREAM}"
                    ${Attribute.FULL_NAME}="${fullName}"
                    ${Attribute.SECURE}="${params.secure}"
                    ${Attribute.HOSTNAME}="${params.hostname}"
                    ${Attribute.PORT}="${params.port}"
                    ${Attribute.PATHNAME}="${params.pathname}"
                    id="${configureButtonId}"
                    class="active action-button"
                >
                    config stream
                </button>
            </div>`;
            const a = e.content.getElementById(configureButtonId);
            a && (a.onclick = this.onConfigureStreamClick);
            return e.content;
        }
        return;
    }

    private static onConfigureStreamClick = (event: MouseEvent): void => {
        const button = event.currentTarget as HTMLAnchorElement;
        const udid = Util.parseStringEnv(button.getAttribute(Attribute.UDID) || '');
        const secure = Util.parseBooleanEnv(button.getAttribute(Attribute.SECURE) || undefined) || false;
        const hostname = Util.parseStringEnv(button.getAttribute(Attribute.HOSTNAME) || undefined) || '';
        const port = Util.parseIntEnv(button.getAttribute(Attribute.PORT) || undefined);
        const pathname = Util.parseStringEnv(button.getAttribute(Attribute.PATHNAME) || undefined) || '';
        if (!udid) {
            throw Error(`Invalid udid value: "${udid}"`);
        }
        if (typeof port !== 'number') {
            throw Error(`Invalid port type: ${typeof port}`);
        }
        const tracker = DeviceTracker.getInstance({
            type: 'android',
            secure,
            hostname,
            port,
            pathname,
        });
        const descriptor = tracker.getDescriptorByUdid(udid);
        if (!descriptor) return;
        event.preventDefault();

        const options: ParamsStreamScrcpy = {
            udid,
            player: '',
            action: ACTION.STREAM_SCRCPY,
            secure,
            hostname,
            port,
            pathname,
        };
        // Use device label (user-assigned name) for the modal title, falling back to model
        const nameEl = button.closest('.device')?.querySelector('.device-name-text');
        const deviceLabel = nameEl?.textContent || descriptor['ro.product.model'] || udid;
        new ConfigureScrcpy(tracker, descriptor, deviceLabel, options, (_result: boolean) => {
            // ConnectModal opens from ConfigureScrcpy.openStream() — home page stays intact
            // HostTracker.destroy() was removed: in the modal flow, the device list must persist
        });
    };
}
