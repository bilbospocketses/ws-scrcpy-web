// src/common/ChannelId.ts
export enum ChannelId {
    VIDEO = 0,
    AUDIO = 1,
    CONTROL = 2,
    DEVICE_MSG = 3,
    METADATA = 4,
    /**
     * A mid-stream capture-session change: the device rotated, or the capture
     * was resized (item 24). Its own channel rather than a re-sent METADATA,
     * because METADATA is the once-per-session envelope — `StreamClientScrcpy`
     * builds the AudioPlayer from it, so re-firing it on every rotation would
     * spawn a fresh audio pipeline each time. A rotation is not "the session
     * metadata arrived", it is "the capture session changed".
     */
    SESSION = 5,
    /**
     * Long text to type on the device, a piece at a time, in JSON: `{id, text}`
     * from the browser, `{id, elapsedMs}` or `{id, error}` back once the device is
     * through with it, and `{cancel: true}` from the browser to end it. Not a
     * control message, because scrcpy cannot say when it is. Before a short text,
     * which goes to scrcpy, `{id, isBusy: true}` asks whether a long one is still
     * being typed, answered with `{id, busy}`. The metadata says whether the
     * server answers here (`typesLongText`).
     */
    TEXT = 6,
}
