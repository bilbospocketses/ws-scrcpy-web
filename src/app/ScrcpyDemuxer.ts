// src/app/ScrcpyDemuxer.ts
import { ChannelId } from '../common/ChannelId';
import type { ControlMessage } from './controlMessage/ControlMessage';
import { DeviceMessageFramer } from './googDevice/DeviceMessageFramer';

const FRAME_HEADER_SIZE = 12; // 8 (PTS) + 4 (size)
const PTS_FLAG_CONFIG = 0x8000000000000000n;
const PTS_FLAG_KEYFRAME = 0x4000000000000000n;
const PTS_CLEAR_FLAGS = 0x3fffffffffffffffn;

const CONNECTION_LOST = 'the connection was lost';

/** What the server says on the TEXT channel. */
interface TextAnswer {
    id: number;
    elapsedMs?: number;
    busy?: boolean;
    error?: string;
}

export interface SessionMetadata {
    deviceName: string;
    videoCodec: string;
    screenWidth: number;
    screenHeight: number;
    audioCodec: string;
    videoEncoder?: string;
    /**
     * Whether the server types long texts on this device (`typeText`). Either way
     * it answers `isDeviceBusy`; an older one says nothing here and answers neither.
     */
    typesLongText?: boolean;
}

export type VideoFrameCallback = (data: Uint8Array, pts: bigint, isConfig: boolean, isKeyframe: boolean) => void;

export type AudioFrameCallback = (data: Uint8Array, pts: bigint, isConfig: boolean) => void;

/**
 * A mid-stream capture-session change — a rotation or a resize (item 24).
 * Deliberately separate from {@link SessionMetadata}: metadata is the
 * once-per-session envelope (codec, audio, device name), and re-sending it to
 * announce a rotation would make `StreamClientScrcpy` build a second
 * AudioPlayer every time the device turned.
 */
export interface SessionChange {
    width: number;
    height: number;
}

/** Called with exactly one whole device message (type byte first). */
export type DeviceMessageCallback = (data: Uint8Array) => void;
export type MetadataCallback = (meta: SessionMetadata) => void;
export type SessionChangeCallback = (change: SessionChange) => void;
export type DisconnectCallback = (ev: CloseEvent) => void;

export class ScrcpyDemuxer {
    private ws: WebSocket;
    private videoCallback?: VideoFrameCallback;
    private audioCallback?: AudioFrameCallback;
    private deviceMsgCallback?: DeviceMessageCallback;
    private metadataCallback?: MetadataCallback;
    private sessionChangeCallback?: SessionChangeCallback;
    private disconnectCallback?: DisconnectCallback;
    private pendingControl: Uint8Array[] = [];
    /** What has no answer on the TEXT channel yet, by the id it went out with. */
    private readonly pendingText = new Map<number, { take: (a: TextAnswer) => void; reject: (e: Error) => void }>();
    private nextTextId = 1;
    /**
     * DEVICE_MSG frames are TCP chunks, not messages (the server relays the
     * control socket's bytes as they arrive), so they are reassembled here.
     * Per demuxer, and so per connection: a refresh builds a new demuxer and
     * starts from an empty buffer.
     */
    private readonly deviceMessages = new DeviceMessageFramer((message) => this.deviceMsgCallback?.(message));

    constructor(url: string) {
        this.ws = new WebSocket(url);
        this.ws.binaryType = 'arraybuffer';
        this.ws.onmessage = this.onMessage;
        this.ws.onopen = () => this.flushPending();
        this.ws.onclose = (ev) => {
            this.rejectPendingText(CONNECTION_LOST);
            this.disconnectCallback?.(ev);
        };
        this.ws.onerror = () => {};
    }

    onVideoFrame(cb: VideoFrameCallback): void {
        this.videoCallback = cb;
    }

    onAudioFrame(cb: AudioFrameCallback): void {
        this.audioCallback = cb;
    }

    onDeviceMessage(cb: DeviceMessageCallback): void {
        this.deviceMsgCallback = cb;
    }

    onMetadata(cb: MetadataCallback): void {
        this.metadataCallback = cb;
    }

    onSessionChange(cb: SessionChangeCallback): void {
        this.sessionChangeCallback = cb;
    }

    onDisconnect(cb: DisconnectCallback): void {
        this.disconnectCallback = cb;
    }

    sendControl(message: ControlMessage): void {
        const payload = message.toUint8Array();
        const msg = new Uint8Array(1 + payload.length);
        msg[0] = ChannelId.CONTROL;
        msg.set(payload, 1);
        if (this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(msg);
        } else {
            this.pendingControl.push(msg);
        }
    }

    /**
     * Type a piece of a long text on the device. Resolves with the milliseconds
     * that took, once the device is through with it; rejects with a reason for the
     * user.
     */
    async typeText(text: string): Promise<number> {
        const { elapsedMs, error } = await this.askText({ text });
        if (typeof elapsedMs !== 'number') throw new Error(error || 'the device did not take it');
        return elapsedMs;
    }

    /** Whether a long text is being typed on the device, by any viewer. Only for a server that sent `typesLongText`, true or false. */
    async isDeviceBusy(): Promise<boolean> {
        return (await this.askText({ isBusy: true })).busy === true;
    }

    private askText(question: { text: string } | { isBusy: true }): Promise<TextAnswer> {
        return new Promise((take, reject) => {
            if (this.ws.readyState !== WebSocket.OPEN) {
                reject(new Error(CONNECTION_LOST));
                return;
            }
            const id = this.nextTextId++;
            this.pendingText.set(id, { take, reject });
            this.sendText({ id, ...question });
        });
    }

    /** Have the server end what it is typing for this stream. The promises of `typeText` reject at once. */
    cancelText(): void {
        this.rejectPendingText('stopped');
        if (this.ws.readyState === WebSocket.OPEN) this.sendText({ cancel: true });
    }

    private sendText(message: object): void {
        const payload = new TextEncoder().encode(JSON.stringify(message));
        const msg = new Uint8Array(1 + payload.length);
        msg[0] = ChannelId.TEXT;
        msg.set(payload, 1);
        this.ws.send(msg);
    }

    private rejectPendingText(reason: string): void {
        for (const { reject } of this.pendingText.values()) reject(new Error(reason));
        this.pendingText.clear();
    }

    close(): void {
        // No answer is read once this side has closed; the close event may take its time.
        this.rejectPendingText(CONNECTION_LOST);
        if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
            this.ws.close();
        }
    }

    private flushPending(): void {
        for (const msg of this.pendingControl) {
            this.ws.send(msg as BufferSource);
        }
        this.pendingControl.length = 0;
    }

    private onMessage = (event: MessageEvent): void => {
        if (!(event.data instanceof ArrayBuffer)) return;
        const raw = new Uint8Array(event.data);
        if (raw.length < 1) return;

        const channel = raw[0];
        const payload = raw.subarray(1);

        switch (channel) {
            case ChannelId.VIDEO:
                this.handleMediaFrame(payload, true);
                break;
            case ChannelId.AUDIO:
                this.handleMediaFrame(payload, false);
                break;
            case ChannelId.DEVICE_MSG:
                this.deviceMessages.push(payload);
                break;
            case ChannelId.METADATA:
                this.handleMetadata(payload);
                break;
            case ChannelId.SESSION:
                this.handleSessionChange(payload);
                break;
            case ChannelId.TEXT:
                this.handleTextAnswer(payload);
                break;
        }
    };

    private handleMediaFrame(payload: Uint8Array, isVideo: boolean): void {
        if (payload.length < FRAME_HEADER_SIZE) return;

        const view = new DataView(payload.buffer, payload.byteOffset);
        const rawPts = view.getBigUint64(0);
        const size = view.getUint32(8);
        const data = payload.subarray(FRAME_HEADER_SIZE, FRAME_HEADER_SIZE + size);

        const isConfig = (rawPts & PTS_FLAG_CONFIG) !== 0n;
        const isKeyframe = (rawPts & PTS_FLAG_KEYFRAME) !== 0n;
        const pts = rawPts & PTS_CLEAR_FLAGS;

        if (isVideo) {
            this.videoCallback?.(data, pts, isConfig, isKeyframe);
        } else {
            this.audioCallback?.(data, pts, isConfig);
        }
    }

    /**
     * A rotation or resize. Guarded like {@link handleMetadata}: a malformed
     * payload must not take the video stream down with it — the picture is
     * still arriving and still decodable, it is only the geometry we failed to
     * learn, and the next session packet will carry it again.
     */
    private handleSessionChange(payload: Uint8Array): void {
        try {
            const change: SessionChange = JSON.parse(new TextDecoder().decode(payload));
            this.sessionChangeCallback?.(change);
        } catch {
            console.error('[ScrcpyDemuxer] Failed to parse session change');
        }
    }

    private handleTextAnswer(payload: Uint8Array): void {
        try {
            const answer: TextAnswer = JSON.parse(new TextDecoder().decode(payload));
            this.pendingText.get(answer.id)?.take(answer);
            this.pendingText.delete(answer.id);
        } catch {
            console.error('[ScrcpyDemuxer] Failed to parse the answer to a text');
        }
    }

    private handleMetadata(payload: Uint8Array): void {
        try {
            const text = new TextDecoder().decode(payload);
            const meta: SessionMetadata = JSON.parse(text);
            this.metadataCallback?.(meta);
        } catch {
            console.error('[ScrcpyDemuxer] Failed to parse metadata');
        }
    }
}
