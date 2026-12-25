import type { DeviceKind } from '../server/goog-device/deviceKind';

export type AudioSource = 'playback' | 'output' | 'mic';

/**
 * Whether audio streaming should default to ON for a given device kind.
 *
 * Returns `true` for all kinds. We default to `--audio-source=playback` with
 * `--audio-dup`, which keeps device audio playing normally while also streaming
 * it to the browser (requires Android 13+ / SDK 33+; the server forces audio
 * off below that threshold — see ScrcpyConnection.start()).
 *
 * The `kind` parameter is preserved for forward-compat in case a future device
 * class needs a different default.
 */
export function audioEnabledDefault(_kind: DeviceKind | undefined): boolean {
    return true;
}

/**
 * Default audio-capture source. Matches scrcpy's own default (`output`) —
 * captures the whole audio output, which silences device playback during the
 * session. `playback` + `--audio-dup` is an opt-in in `ConfigureScrcpy` for
 * users who want device audio to keep playing while they mirror (Android 13+).
 */
export const DEFAULT_AUDIO_SOURCE: AudioSource = 'output';

/**
 * The SDK level in a `ro.build.version.sdk` value, or undefined when it does
 * not name one: the server sends a device's first record before it has read any
 * property. Unknown is not "too old" — a stream asks for audio then, and the
 * server, which reads the level itself, turns it off below SDK 30.
 */
export function knownSdk(value: string | number | undefined): number | undefined {
    const sdkInt = Number.parseInt(String(value), 10);
    return sdkInt > 0 ? sdkInt : undefined;
}

/** scrcpy can capture audio starting at Android 11 / SDK 30. Older devices can't. */
export function audioCaptureSupported(sdkInt: number): boolean {
    return Number.isFinite(sdkInt) && sdkInt >= 30;
}

/** `--audio-dup` (keeps device audio playing during capture) requires Android 13+. */
export function audioDupSupported(sdkInt: number): boolean {
    return Number.isFinite(sdkInt) && sdkInt >= 33;
}

/**
 * Default audio source for a given SDK. Always `output` today — that's
 * scrcpy's own default and it works on every audio-capable SDK (30+).
 * Accepts `sdkInt` for forward-compat in case we ever want to re-tier
 * (e.g. a future SDK that only supports a particular source).
 */
export function defaultAudioSourceForSdk(_sdkInt: number | undefined): AudioSource {
    return DEFAULT_AUDIO_SOURCE;
}
