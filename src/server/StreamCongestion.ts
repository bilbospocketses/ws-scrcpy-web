// src/server/StreamCongestion.ts
//
// Shed stream media when the browser is not keeping up.
//
// WHY THIS EXISTS. `ScrcpyConnection.sendChannel` used to call `ws.send()` for
// every packet and never looked at `ws.bufferedAmount`. A browser that stops
// reading (a stalled network, a frozen tab) therefore made the server buffer
// video in memory without limit: measured ~12.5 MB after 3 s with a raw client
// that stopped reading, growing for as long as the socket stayed OPEN.
//
// WHY SHED, NOT PAUSE. Pausing the device socket would push the backlog back to
// scrcpy-server and deliver it later, which for a live mirror means a picture
// that is seconds or minutes stale. Dropping media and restarting at a fresh
// keyframe keeps the picture live, at the cost of a visible skip.
//
// WHAT IS NEVER SHED. Config packets (tiny, and a decoder cannot start without
// one). Device messages and session packets do not pass through here at all.
//
// WHY RESUME AT A KEYFRAME. After a gap, the next delta frame refers to frames
// the browser never received and decodes as garbage. So once the backlog drains
// the caller asks the device for a keyframe (`TYPE_RESET_VIDEO`, the same reset
// #703 uses, which also brings a fresh config) and video resumes only when a
// keyframe arrives. Audio resumes as soon as the backlog drains: its packets
// decode independently.
//
// Pure: the caller passes `bufferedAmount` in, so the state machine is
// testable without a socket.

export type StreamFrameKind = 'config' | 'keyframe' | 'frame';
export type CongestionState = 'flowing' | 'congested' | 'awaiting-keyframe';

/** 4 MiB: about 4 s of scrcpy's default 8 Mb/s video. Past this the picture is already badly late. */
export const DEFAULT_HIGH_WATER = 4 * 1024 * 1024;
/** 1 MiB: resume only once the backlog is well clear of the mark, so the gate does not flap. */
export const DEFAULT_LOW_WATER = 1024 * 1024;

export type CongestionEvent =
    | { type: 'congested'; bufferedAmount: number }
    | {
          type: 'drained';
          afterMs: number;
          videoShed: number;
          audioShed: number;
          peakBufferedAmount: number;
          /** False when no video is missing: it goes on with the next frame of any kind. */
          awaitingKeyframe: boolean;
      }
    | { type: 'resumed'; waitedMs: number; deltasSkipped: number };

/** The answer for one packet, video or audio, or for one check(). The caller acts on all three fields. */
export interface CongestionDecision {
    send: boolean;
    /** Ask the device for a fresh keyframe now (once per drain that left a gap in the video). */
    requestKeyframe: boolean;
    /** State changes, each worth one log line. Two when a keyframe finds the backlog gone. */
    events: CongestionEvent[];
}

export interface StreamCongestionOptions {
    highWater?: number;
    lowWater?: number;
    now?: () => number;
}

export class StreamCongestion {
    private readonly highWater: number;
    private readonly lowWater: number;
    private readonly now: () => number;
    private current: CongestionState = 'flowing';
    private congestedAt = 0;
    private videoShed = 0;
    private audioShed = 0;
    private peak = 0;
    /** Delta frames dropped after the drain, waiting for a keyframe to resume on. */
    private deltasSkipped = 0;
    private drainedAt = 0;
    /** Video was shed since the last keyframe sent, so a delta frame would decode as garbage. */
    private videoGap = false;

    constructor(options: StreamCongestionOptions = {}) {
        this.highWater = options.highWater ?? DEFAULT_HIGH_WATER;
        this.lowWater = options.lowWater ?? DEFAULT_LOW_WATER;
        this.now = options.now ?? Date.now;
        if (!(this.lowWater < this.highWater)) {
            throw new Error(
                `StreamCongestion: lowWater (${this.lowWater}) must be below highWater (${this.highWater})`,
            );
        }
    }

    public get state(): CongestionState {
        return this.current;
    }

    /** Decide one video packet. `bufferedAmount` is the socket's unsent bytes right now. */
    public video(kind: StreamFrameKind, bufferedAmount: number): CongestionDecision {
        const decision = this.meet(bufferedAmount);
        if (kind === 'config') return decision;

        if (this.current === 'congested') {
            this.videoShed += 1;
            this.videoGap = true;
            return { ...decision, send: false };
        }
        if (this.current === 'awaiting-keyframe') {
            if (kind === 'keyframe') {
                this.current = 'flowing';
                this.videoGap = false;
                const resumed: CongestionEvent = {
                    type: 'resumed',
                    waitedMs: this.now() - this.drainedAt,
                    deltasSkipped: this.deltasSkipped,
                };
                // The keyframe is here, so there is none to ask for.
                return { send: true, requestKeyframe: false, events: [...decision.events, resumed] };
            }
            this.deltasSkipped += 1;
            return { ...decision, send: false };
        }
        return decision;
    }

    /** Decide one audio packet. Shed only while congested; config always passes. */
    public audio(kind: StreamFrameKind, bufferedAmount: number): CongestionDecision {
        const decision = this.meet(bufferedAmount);
        if (kind !== 'config' && this.current === 'congested') {
            this.audioShed += 1;
            return { ...decision, send: false };
        }
        return decision;
    }

    /**
     * Look at the backlog with no packet in hand. A device with a still screen and
     * no sound sends none, so while `state` is `congested` the caller also asks on
     * a timer. There is nothing to send or shed: only the events and the keyframe
     * request count.
     */
    public check(bufferedAmount: number): CongestionDecision {
        return this.meet(bufferedAmount);
    }

    /**
     * What every packet does first, whichever stream it is from: apply the water
     * marks, and report a transition with the keyframe request that belongs to it.
     * Any packet, or check(), can be the one that finds the backlog gone, and the
     * transition is seen only once, so a caller that drops it leaves video
     * waiting for a keyframe nobody asked for.
     */
    private meet(bufferedAmount: number): CongestionDecision {
        const event = this.update(bufferedAmount);
        return {
            send: true,
            requestKeyframe: event?.type === 'drained' && event.awaitingKeyframe,
            events: event ? [event] : [],
        };
    }

    /** Apply the water marks. Returns the event for a transition made on this call. */
    private update(bufferedAmount: number): CongestionEvent | undefined {
        if (this.current === 'congested') {
            this.peak = Math.max(this.peak, bufferedAmount);
            if (bufferedAmount > this.lowWater) return undefined;
            this.current = this.videoGap ? 'awaiting-keyframe' : 'flowing';
            this.drainedAt = this.now();
            this.deltasSkipped = 0;
            return {
                type: 'drained',
                afterMs: this.now() - this.congestedAt,
                videoShed: this.videoShed,
                audioShed: this.audioShed,
                peakBufferedAmount: this.peak,
                awaitingKeyframe: this.videoGap,
            };
        }
        if (bufferedAmount <= this.highWater) return undefined;
        this.current = 'congested';
        this.congestedAt = this.now();
        this.videoShed = 0;
        this.audioShed = 0;
        this.peak = bufferedAmount;
        return { type: 'congested', bufferedAmount };
    }
}
