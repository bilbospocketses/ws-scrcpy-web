# ws-scrcpy-web Technical Guide

This document covers the internal architecture of ws-scrcpy-web -- a browser-based Android screen mirroring tool that bridges scrcpy-server's TCP sockets to a multiplexed WebSocket for real-time video, audio, and input control in the browser.

**Target audience:** Developers who need to understand, modify, or debug the codebase without re-discovering its internals.

**scrcpy-server version:** 5.0 — the bundled seed, vanilla Genymobile binary, no modifications. Authoritative source is `SERVER_VERSION` in `src/common/Constants.ts`. It is also the newest scrcpy-server the in-app dependency updater offers (since 2026-10-07): a newer scrcpy release is reached through an app release that bumps it after testing.

---

## Table of Contents

> **On `§NN` in source comments.** This guide has sections **1-28**, and a comment citing one
> in that range means this document -- with the single exception noted below. Comments citing
> **§29 and above** -- `§30`, `§32`, `§34`, `§36`, `§39`, `§40`, `§49` -- do **not**: they are
> historical references to numbered items in the maintainer's internal planning file, which is
> not part of this repository, and several of those numbers were reassigned or archived as that
> file evolved. They are left in place because they still carry provenance for the maintainer,
> but do not go looking for a section here that matches -- there has never been one.
>
> **The one exception is `§27` in `src/server/api/ServerShutdownApi.ts`**, which predates section
> 27 below and refers to that planning file, not to this document. It is about the Settings
> "stop server & exit" button; section 27 here is about the Settings dialog's tabs and staged
> saves. Every other `§1`-`§27` citation in the tree means this guide.

1. [Directory Structure](#1-directory-structure)
2. [Communication Protocol](#2-communication-protocol)
3. [Video Pipeline](#3-video-pipeline)
4. [Audio Pipeline](#4-audio-pipeline)
5. [Input Pipeline](#5-input-pipeline)
6. [Public Stream API](#6-public-stream-api)
7. [Quality Protection System](#7-quality-protection-system)
8. [Device Probe and Codec Selection](#8-device-probe-and-codec-selection)
9. [Server Architecture](#9-server-architecture)
10. [Build and Development](#10-build-and-development)
11. [Known Issues and Fixes](#11-known-issues-and-fixes)
12. [Release Checklist](#12-release-checklist)
13. [Dependency Updater](#13-dependency-updater)
14. [Home Page Architecture](#14-home-page-architecture)
15. [Logging](#15-logging)
16. [Device Labels](#16-device-labels)
17. [Sleep/Wake Toggle](#17-sleepwake-toggle)
18. [node-pty Prebuilt Resolution](#18-node-pty-prebuilt-resolution)
19. [Service Mode Architecture](#19-service-mode-architecture)
20. [Launcher Architecture](#20-launcher-architecture)
21. [Tray Helper](#21-tray-helper)
22. [In-App Updater (Velopack)](#22-in-app-updater-velopack)
23. [First-Run Modal Gating](#23-first-run-modal-gating)
24. [Access Control & Request Gating](#24-access-control--request-gating)
25. [Why the Screen Is Black](#25-why-the-screen-is-black)
26. [Container Image (Docker)](#26-container-image-docker)
27. [Settings: Tabs, Staged Saves and the Batch Write-Ahead Log](#27-settings-tabs-staged-saves-and-the-batch-write-ahead-log)
28. [Local HTTPS](#28-local-https)

---

## 1. Directory Structure

```
src/
├── app/                              # Browser-side code (webpack bundle)
│   ├── player/
│   │   ├── WebCodecsPlayer.ts        # WebCodecs VideoDecoder, codec detection, canvas rendering
│   │   ├── BasePlayer.ts             # State machine, stats tracking, TypedEmitter base
│   │   ├── BaseCanvasBasedPlayer.ts  # Canvas/layer management, frame queue, rAF loop
│   │   ├── h264-utils.ts             # H.264 SPS parser (profile, level, dimensions, SAR)
│   │   ├── h265-utils.ts             # H.265 SPS/VPS parser, NALU type detection
│   │   ├── av1-utils.ts              # AV1 OBU parser, Sequence Header, AV1CodecConfigurationRecord
│   │   ├── webCodecsConfig.ts        # Codec strings, decode-support probe, CONFIGLESS_CODECS
│   │   ├── webCodecsDefaults.ts      # Default video settings, apart from the player so the config dialog does not load it
│   │   └── decodeWatchdogMessage.ts  # Browser-aware stall message (see 3.7)
│   ├── audio/
│   │   ├── AudioPlayer.ts            # WebCodecs AudioDecoder, multi-codec, worklet orchestration
│   │   └── PcmWorklet.ts             # AudioWorklet source (ring buffer, inline as string literal)
│   ├── interactionHandler/
│   │   ├── InteractionHandler.ts     # Base: static document.body listeners, touch coordinate math
│   │   └── FeaturedInteractionHandler.ts  # Mouse-to-touch mapping, right-click=BACK, scroll
│   ├── googDevice/
│   │   ├── client/
│   │   │   ├── StreamClientScrcpy.ts # Main client: connects demuxer, player, touch, audio, UHID
│   │   │   ├── ConfigureScrcpy.ts    # Stream configuration modal (extends Modal)
│   │   │   ├── ConnectModal.ts      # Stream experience modal (extends Modal)
│   │   │   ├── ShellModal.ts         # ADB shell terminal modal (extends Modal)
│   │   │   ├── ListFilesModal.ts    # File browser modal (extends Modal)
│   │   │   ├── SendTextModal.ts     # Send text as key presses (extends Modal, section 5.5)
│   │   │   ├── FileIconUtils.ts     # SVG file type icons + extension mapping
│   │   │   ├── streamDeepLink.ts     # #!action=stream links open a device's stream (section 14)
│   │   │   └── DeviceTracker.ts      # Device list UI
│   ├── ui/
│   │   ├── Modal.ts                  # Abstract base class: native <dialog> with glassmorphism
│   │   └── __tests__/modal.test.ts   # Modal unit tests (19 tests)
│   │   ├── UhidManager.ts            # Creates/destroys UHID keyboard+mouse devices
│   │   ├── UhidKeyboardHandler.ts    # Keyboard events -> USB HID key reports
│   │   ├── UhidMouseHandler.ts       # Pointer lock mouse -> USB HID mouse reports
│   │   ├── KeyInputHandler.ts        # Legacy scrcpy keycode input (Android keycodes)
│   │   ├── injectText.ts             # What can be typed on the device, and how much of it at a time (section 5.5)
│   │   ├── textTyping.ts             # Short texts through scrcpy, long ones piece by piece (section 5.5)
│   │   ├── hid-usage-tables.ts       # Browser code -> USB HID keycode mapping tables
│   │   └── toolbox/                  # Toolbar UI (GoogToolBox)
│   ├── controlMessage/
│   │   ├── ControlMessage.ts         # Base class, type constants (0-17, 101-102)
│   │   ├── TouchControlMessage.ts    # 32-byte binary touch event
│   │   ├── KeyCodeControlMessage.ts  # Android keycode event
│   │   ├── ScrollControlMessage.ts   # Scroll event with position
│   │   ├── UhidCreateMessage.ts      # UHID device creation with HID descriptors
│   │   ├── UhidInputMessage.ts       # UHID input reports (keyboard 8-byte, mouse 4-byte)
│   │   └── UhidDestroyMessage.ts     # UHID device teardown
│   ├── client/
│   │   ├── BaseClient.ts             # URL parameter parsing, session setup
│   │   ├── DeviceProbeClient.ts      # Browser-side probe: WebSocket to server DeviceProbe
│   │   └── HostTracker.ts            # Starts the device list for this server's local tracker
│   ├── ScrcpyDemuxer.ts              # WebSocket channel demultiplexer (browser-side)
│   └── index.ts                      # Browser entry point
├── server/                            # Node.js server
│   ├── ScrcpyConnection.ts           # TCP-to-WebSocket bridge (the core server middleware)
│   ├── FrameReader.ts                # Parses scrcpy frame format from TCP stream
│   ├── ScrcpyOptions.ts              # Builds scrcpy-server CLI arguments
│   ├── DeviceProbe.ts                # Probes device for available encoders via ADB
│   ├── AdbClient.ts                  # ADB command wrapper (push, shell, reverse)
│   ├── Config.ts                     # Configuration loader (env vars + config.json)
│   ├── index.ts                      # Server entry point, service/middleware registration
│   ├── mw/
│   │   ├── Mw.ts                     # Middleware base class
│   │   ├── WebsocketMultiplexer.ts   # Multiplexes sub-protocols over a single WS
│   │   └── HostTracker.ts            # Announces the local device tracker (HSTS channel)
│   ├── goog-device/DeviceTyper.ts    # Types long text with `input text`, one piece at a time per device (section 5.5)
│   └── services/
│       ├── HttpServer.ts             # HTTP listener; static files via ../StaticFileServer.ts
│       └── WebSocketServer.ts        # WS upgrade handler, routes to middleware
├── common/                            # Shared between server and browser
│   ├── ChannelId.ts                  # Channel enum: VIDEO=0, AUDIO=1, CONTROL=2, DEVICE_MSG=3, METADATA=4, SESSION=5, TEXT=6
│   ├── ScrcpyCodec.ts               # Codec ID constants (4-byte magic values) and name lookup
│   ├── Constants.ts                  # Server version, package name, device paths
│   ├── Action.ts                     # WebSocket action identifiers (STREAM_SCRCPY, PROBE_DEVICE, etc.)
│   ├── ProbeResult.ts                # Probe response interface
│   ├── encoderName.ts                # The one codec matcher for Android encoder names, video and audio
│   ├── StreamUrlParams.ts           # Stream URL params + video_codec_options builder
│   └── TypedEmitter.ts              # Type-safe event emitter ('error' guarded — see 25.7)
└── style/app.css                      # Home-page CSS (@imports ws-scrcpy.css for stream/toolbar styles)
```

---

## 2. Communication Protocol

### 2.1 WebSocket Multiplexing

All communication between browser and server flows through a single WebSocket connection. Every message is prefixed with a 1-byte channel identifier:

| Channel | ID | Direction | Purpose |
|---------|-----|-----------|---------|
| `VIDEO` | `0` | Server -> Browser | Encoded video frames |
| `AUDIO` | `1` | Server -> Browser | Encoded audio frames |
| `CONTROL` | `2` | Browser -> Server | Touch, key, scroll, UHID commands |
| `DEVICE_MSG` | `3` | Server -> Browser | Clipboard, ACK and UHID output from device. Relayed as raw control-socket chunks, not one message per frame; the browser reassembles them (`DeviceMessageFramer`). An unknown message type stops reassembly for the rest of the connection, since its length, and so the next message's start, cannot be known |
| `METADATA` | `4` | Server -> Browser | Session metadata (sent once at start) |
| `SESSION` | `5` | Server -> Browser | Capture-session change: the device rotated or the capture was resized (`{width, height}` JSON, sent on each change) |
| `TEXT` | `6` | Both | Long text to type on the device (JSON): `{id, text}` from the browser, `{id, elapsedMs}` or `{id, error}` back when the device is through with it, `{cancel: true}` from the browser to end it; `{id, isBusy: true}` asks whether one is being typed, answered with `{id, busy}` (section 5.5) |

Wire format for every WebSocket message:

```
[1 byte: channel ID] [N bytes: payload]
```

The channel byte is prepended by `ScrcpyConnection.sendChannel()` on the server and stripped by `ScrcpyDemuxer.onMessage()` in the browser.

### 2.2 Session Metadata

Sent once on channel 4 immediately after the TCP sockets are established. The payload is a UTF-8 JSON string:

```json
{
    "deviceName": "Pixel 7",
    "videoCodec": "h265",
    "screenWidth": 1080,
    "screenHeight": 2400,
    "audioCodec": "opus",
    "videoEncoder": "c2.qcom.hevc.encoder"
}
```

The browser uses this to initialize the player canvas dimensions, configure the audio decoder, and populate the quality stats overlay.

### 2.3 Media Frame Format

Video (channel 0) and audio (channel 1) frames share an identical wire format:

```
[8 bytes: PTS (uint64 big-endian)] [4 bytes: size (uint32 big-endian)] [size bytes: encoded data]
```

The 12-byte header is defined in both `FrameReader.ts` (server) and `ScrcpyDemuxer.ts` (browser) as `FRAME_HEADER_SIZE = 12`.

### 2.4 PTS Flag Bits

The top two bits of the 64-bit PTS field carry frame type information:

| Bit | Mask | Meaning |
|-----|------|---------|
| 63 (MSB) | `0x8000000000000000` | Config packet (SPS/PPS, AudioSpecificConfig, etc.) |
| 62 | `0x4000000000000000` | Keyframe (IDR for H.264/H.265, key OBU for AV1) |

The actual presentation timestamp is extracted by masking with `0x3FFFFFFFFFFFFFFF`:

```typescript
const isConfig = (rawPts & PTS_FLAG_CONFIG) !== 0n;
const isKeyframe = (rawPts & PTS_FLAG_KEYFRAME) !== 0n;
const pts = rawPts & PTS_CLEAR_FLAGS;
```

These flags are set by scrcpy-server on the TCP stream, parsed by `FrameReader` on the server, then re-encoded into the WebSocket frame headers by `ScrcpyConnection.startForwarding()`. The browser's `ScrcpyDemuxer.handleMediaFrame()` parses them again.

### 2.5 Control Messages (Browser -> Server)

Control messages are sent on channel 2. The browser prepends the channel byte, and the server's `ScrcpyConnection.onSocketMessage()` strips it before forwarding the raw payload to the scrcpy-server control socket.

Each control message type is identified by its first byte:

| Type | ID | Description |
|------|----|-------------|
| `TYPE_KEYCODE` | `0` | Android keycode press/release |
| `TYPE_TEXT` | `1` | Text injection (payload: length u32 BE, UTF-8 text; scrcpy's limit is 300 bytes). For short texts only: a long one loses characters this way (section 5.5) |
| `TYPE_TOUCH` | `2` | Touch event (32 bytes payload) |
| `TYPE_SCROLL` | `3` | Scroll event with position |
| `TYPE_BACK_OR_SCREEN_ON` | `4` | Back button or wake screen |
| `TYPE_GET_CLIPBOARD` | `8` | Request clipboard content (payload: `copy_key` u8) |
| `TYPE_SET_CLIPBOARD` | `9` | Set clipboard content (payload: sequence u64 BE, paste u8, length u32 BE, text) |
| `TYPE_UHID_CREATE` | `12` | Create UHID virtual device |
| `TYPE_UHID_INPUT` | `13` | Send HID input report |
| `TYPE_UHID_DESTROY` | `14` | Destroy UHID virtual device |

---

## 3. Video Pipeline

### 3.1 Server Side: TCP to WebSocket Bridge

The connection lifecycle in `ScrcpyConnection.start()`:

1. **Push binary:** ADB-push `scrcpy-server.jar` to `/data/local/tmp/scrcpy-server.jar`
2. **TCP server:** Create an ephemeral-port TCP server on `127.0.0.1`
3. **ADB reverse tunnel:** `adb reverse localabstract:scrcpy_<scid> tcp:<port>` so scrcpy-server can connect back
4. **Launch scrcpy-server:** Via `adb shell` with `CLASSPATH=/data/local/tmp/scrcpy-server.jar app_process / com.genymobile.scrcpy.Server <version> <options>` — `<version>` is not hard-coded here: it resolves from the on-disk marker via `src/server/scrcpyServerVersion.ts` (falling back to `SERVER_VERSION`, currently `5.0`), because the version string the server is launched with **must** match the JAR that was pushed in step 1. Mismatching the two is what broke mirroring on fresh installs before beta.73 — a v3 server started with a v4 parser reading its output.
5. **Accept 3 TCP sockets:** Video, audio, and control, in that order (10-second timeout)
6. **Parse metadata:** 76 bytes from the video socket:
   - Bytes 0-63: Device name (null-terminated UTF-8, padded to 64 bytes)
   - Bytes 64-67: Video codec ID (uint32 BE, e.g., `0x68323635` = "h265")
   - Bytes 68-71: Screen width (uint32 BE)
   - Bytes 72-75: Screen height (uint32 BE)
   - Audio socket: 4 bytes for audio codec ID (or `0x00000000` disabled / `0x00000001` error)
7. **Send metadata:** JSON on channel 4 to the browser
8. **Start forwarding:** `FrameReader` instances on video and audio TCP sockets parse the frame-header format and forward via `sendChannel()`

The `FrameReader` accumulates TCP chunks into an internal buffer and drains complete frames (12-byte header + payload). It emits typed `ScrcpyFrame` objects with `type: 'config' | 'keyframe' | 'frame'`.

It also emits `ScrcpySessionChange` objects. scrcpy v4 interleaves **session packets** on the video socket whenever the capture session changes — a rotation or a resize — marked by the MSB of the first 8 bytes and carrying `{flags, width, height}` in 12 bytes with no payload following. `onSessionChange` reports them; `ScrcpyConnection` forwards each on channel 5. The width and height are scrcpy's own video size, which is the number the browser must size by — see §11.1.

### 3.2 Browser Side: Demuxer to Player

`ScrcpyDemuxer` receives binary WebSocket messages, strips the channel byte, and dispatches:

```
WebSocket -> ScrcpyDemuxer.onMessage()
    -> channel 0 -> handleMediaFrame() -> videoCallback(data, pts, isConfig, isKeyframe)
    -> channel 1 -> handleMediaFrame() -> audioCallback(data, pts, isConfig)
    -> channel 3 -> deviceMsgCallback(payload)
    -> channel 4 -> handleMetadata() -> metadataCallback(parsed JSON)
    -> channel 5 -> handleSessionChange() -> sessionChangeCallback({width, height})
    -> channel 6 -> handleTextAnswer() -> settles the promise of typeText()
```

Channel 5 is deliberately not a re-sent channel 4. `StreamClientScrcpy.onMetadata` constructs the `AudioPlayer`, so announcing a rotation by re-sending METADATA would build a fresh audio pipeline on every rotation.

`StreamClientScrcpy` wires the callbacks:
- `onVideoFrame` -> `WebCodecsPlayer.pushVideoFrame()`
- `onAudioFrame` -> `AudioPlayer.pushFrame()`
- `onMetadata` -> Initialize audio player, set canvas dimensions

### 3.3 Codec Detection and Configuration

`WebCodecsPlayer.parseConfig()` receives config packets (PTS bit 63 set) and auto-detects the codec by inspecting the bitstream:

**H.264 detection:** Looks for Annex B start codes (`00 00 00 01` or `00 00 01`), then checks if the first NALU type is 7 (SPS). Parses the SPS via `parseSPS()` from `h264-utils.ts` to extract profile, level, and dimensions. Generates a WebCodecs codec string like `avc1.42E01E`.

**H.265 detection:** Same start code scan, but checks for HEVC NALU types VPS (32) or SPS (33) using `hevcNalType()`. Parses via `parseHevcSPS()` from `h265-utils.ts`. Generates codec strings like `hev1.1.6.L93.B0`.

**AV1 detection:** No Annex B start codes present. First tries `parseAv1ConfigRecord()` (4-byte AV1CodecConfigurationRecord with marker bit = 1), then falls back to raw OBU Sequence Header parsing via `parseAv1SequenceHeader()`. Generates codec strings like `av01.0.04M.08`.

**VP8 / VP9 — no *usable* config packet.** ⚠️ An earlier version of this paragraph said scrcpy sends no config packet at all for these codecs. **That is wrong**, and a wire capture disproves it: every VP9 session opens with a frame carrying MediaCodec's `BUFFER_FLAG_CODEC_CONFIG` — 12 bytes, roughly 15ms ahead of the first keyframe.

What is true is that those 12 bytes are not parameter sets we can build a `VideoDecoderConfig.description` from. `parseConfig()` looks for Annex B SPS/PPS or an AV1 sequence header, finds neither, and returns null — so the config branch configures nothing for them. Instead `setSessionInfo()` sees a codec in `CONFIGLESS_CODECS` (`webCodecsConfig.ts`) and calls `configureFromMetadata()`, configuring the decoder from the session metadata's dimensions. Codec strings are `vp8` and `vp09.00.10.08` — VP9 needs the full parameterized form, since a bare `vp9` is not a registered WebCodecs string.

The full codec-string map lives in `WEBCODECS_CODEC_STRING` (`src/app/player/webCodecsConfig.ts`), which is also what `VideoDecoder.isConfigSupported()` is probed with.

### 3.4 Decoder Configuration and Frame Framing

Config data reaches the decoder **once, via `VideoDecoderConfig.description`** at `configure()` time — it is not prepended per keyframe. `buildDecoderConfig()` in `webCodecsConfig.ts` owns this:

- **H.264 / H.265:** `description` must be a real ISOBMFF `avcC` / `hvcC` box, **not** raw Annex B — WebCodecs rejects Annex B start codes there. `buildAvcCBox()` / `buildHvcCBox()` extract the SPS/PPS (and VPS) NALs out of the Annex B config packet and build the box. Passing raw Annex B instead is what made H.264 and H.265 render a black screen until beta.75; AV1 was unaffected, which is why it went unnoticed.
- **AV1, VP8, VP9:** no `description` at all. AV1 carries its sequence header in the keyframe; VP8/VP9 have no parameter sets.

Because the `avcC`/`hvcC` box declares **4-byte length-prefixed** NAL framing, every subsequent chunk must match it — and scrcpy's wire format is Annex B. So H.264/H.265 frames are re-framed on the way in:

```typescript
// The avcC/hvcC `description` set at configure() time declares 4-byte
// length-prefixed NAL framing — every chunk must match it. scrcpy's wire
// format is Annex B, so H.264/H.265 need re-framing; AV1, VP8 and VP9
// have no NAL framing concept and pass through untouched.
const chunkData =
    this.detectedCodec === 'h264' || this.detectedCodec === 'h265' ? annexBToLengthPrefixed(data) : data;

// `configData` is the readiness signal for codecs that send a config packet.
// VP8/VP9 never send one — the decoder was configured up front from session
// metadata instead — so gate on "decoder is ready" rather than "config bytes
// arrived", or every frame would be dropped.
if (isKeyframe && (this.configData || isConfiglessCodec(this.detectedCodec))) {
    this.decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: Number(pts), data: chunkData }));
}
```

### 3.5 Decoder Configuration

When a config packet arrives, `WebCodecsPlayer` calls `VideoDecoder.configure()` with:

```typescript
this.decoder.configure({
    codec: result.codec,       // e.g., "hev1.1.6.L93.B0"
    codedWidth: codedW,        // From SPS parse (may include alignment padding)
    codedHeight: codedH,       // e.g., 1088 for a 1080p stream
    optimizeForLatency: true,
});
```

The canvas is sized to the **display dimensions** (from scrcpy metadata), not the coded dimensions. This distinction matters; see [Known Issues](#111-h265-coded-vs-display-dimensions).

### 3.6 Canvas Rendering

`drawDecoded()` pulls decoded `VideoFrame` objects from a queue and renders them to a 2D canvas:

```typescript
protected drawDecoded = (): void => {
    const frame: VideoFrame = this.decodedFrames.shift().frame;
    drawVideoFrame(this.context, frame, this.tag.width, this.tag.height);
    frame.close();
};
```

`drawVideoFrame()` (`videoFrameDraw.ts`) scales the frame to the canvas when its coded size equals its display size or exceeds it by at most 128 pixels in each dimension (`MAX_ALIGNMENT_PADDING`). A larger difference uses the coded rect as the source; see [Known Issues](#112-edge-h265-canvas-rendering).

The frame queue is drained via `requestAnimationFrame`. When the queue is empty, the rAF loop stops and restarts when new frames arrive.

### 3.7 Decode Watchdog

The `VideoDecoder` `error` callback covers a decoder that faults. It does not cover one that configures cleanly, accepts every chunk it is given, and simply never emits a frame — which is what a browser advertising support it does not actually have looks like from the inside. That shape used to produce a black canvas and a silent console, indistinguishable from a slow connection.

`WebCodecsPlayer` arms a timer (`DECODE_WATCHDOG_MS`, 5s) after each `configure()` and clears it on the first `output` callback and on `stop()`. Re-arming on each `configure()` means a stream that reconfigures mid-flight gets a fresh grace period rather than a spurious warning.

**It is no longer purely diagnostic.** On expiry it does two things:

1. **Reports**, via `decodeWatchdogMessage()` — which takes the browser family, so it does not tell a Chrome user to switch to a Chromium browser, and only mentions Firefox's H.264/H.265 handling when that is actually the codec involved. Chromium gets pointed at `chrome://gpu` instead.
2. **Asks the device for a fresh keyframe**, by emitting `video-stalled`, which `StreamClientScrcpy` turns into `TYPE_RESET_VIDEO`. Bounded to `MAX_KEYFRAME_REQUESTS` (3): a browser that genuinely cannot decode the codec will never recover, and should not have reset requests pinned on the device forever. The full explanation is logged once; retries add a short line each.

That second half matters because keyframes are scarce — see §25.2 — so a stream that misses one has nothing to resynchronize on. A related change lives in the `error` callback: it calls `recoverDecoder()` rather than `stop()`, because `stop()` parks the player in `STOPPED` and `onVideoFrame` only revives from `PAUSED`, so a single fault used to end the session permanently.

`recoverDecoder()` asks the device for a keyframe too, and it has a limit of its own: `MAX_REQUESTS_AFTER_REFUSALS` (3) in a row with no decoded picture between them; a picture, or **Refresh**, starts the count anew. Up to 0.5.13 there was none, so a browser that refused the codec had the device's encoder restarted for as long as the stream was open. After the limit one console line says so, and the decoder waits, rebuilt but not set up, for a keyframe that comes by itself; it is then set up from the session's metadata (VP8, VP9) or from the last config packet (the other codecs).

See [8.3](#83-codec-support-probing-and-the-firefox-quirk) for the check that runs before this point, §25 for the four different things a black picture can mean, and issue #498 for the report that prompted all of it.

---

## 4. Audio Pipeline

### 4.1 Codec Support

| Codec | WebCodecs String | Config Handling | Notes |
|-------|-----------------|-----------------|-------|
| Opus | `opus` | No config packet needed; configure immediately | Default codec, most reliable |
| AAC | `mp4a.40.2` | Config packet = AudioSpecificConfig; reconfigure decoder on receipt | |
| FLAC | `flac` | Config packet = STREAMINFO block; reconfigure decoder on receipt | |
| Raw PCM | N/A | Bypasses AudioDecoder entirely | S16LE interleaved stereo, converted to Float32 |

### 4.2 AudioPlayer Architecture

```
ScrcpyDemuxer (channel 1)
    -> AudioPlayer.pushFrame(data, pts, isConfig)
        -> empty? Drop it, unless it is the first config packet
        -> raw? pushRawPcm() -> convert S16LE -> Float32 -> worklet
        -> isConfig? Store configData, (re)configure decoder
        -> else: AudioDecoder.decode() -> postDecodedAudio() -> worklet
```

The `AudioContext` is created with `latencyHint: 'interactive'` and `sampleRate: 48000`. A `GainNode` between the worklet and destination provides volume control.

**Decoder errors.** WebCodecs closes an `AudioDecoder` that reports an error, and a closed decoder never decodes again. `AudioPlayer` therefore replaces it with a new one, configured with the same codec and the stored config packet, so the sound goes on; packets already queued behind the rejected one are lost with the old decoder. A `decode()` or `configure()` that throws is handled the same way. The console gets one `[AudioPlayer] Decoder error` line per run of errors. After `MAX_DECODER_ERRORS_IN_A_ROW` (10) errors with no decoded frame in between, the player stops rebuilding and logs once that sound is off and why. Nothing in the UI reports it. Whether the device sent any sound at all is in the server log's `audio summary` line (25.6).

**Empty packets** are dropped, with one `[AudioPlayer] dropped an empty audio packet` warning per session. The exception is an empty first config packet: AAC is configured with it and plays in Chrome, while for FLAC Chrome rejects it and the decoder-error lines say so.

### 4.3 PcmWorklet Ring Buffer

The `PcmWorklet` is loaded via Blob URL (the source code is an inline string in `PcmWorklet.ts`). It implements a simple ring buffer:

- Decoded audio frames arrive as `Float32Array[]` channel data via `port.postMessage()`
- The `process()` callback reads from the queue, filling the 128-sample output buffer
- On underrun, remaining samples are filled with silence (zeros)
- Transferable arrays are used for zero-copy message passing

**Catching up after a stall.** Sound that a stall held back arrives in a burst, and played at normal speed it would leave everything after it late until the stream ends. The worklet therefore drops delay that is not in use, and decides that by the **lowest** length of the queue, taken for every second played:

- Above 0.2 s in each of 10 seconds in a row: what the queue never went below is surplus. It is dropped once, oldest blocks first, down to 0.1 s and never the last block. The user hears one skip.
- A second whose lowest length is higher than that of any second before it, by more than 0.1 s: the burst is still arriving, so the 10 seconds start again. This gives one skip instead of several.
- A second at or below 0.2 s: the queue is in use, and nothing is dropped.

A limit on the queue's length would not do. On a connection that stalls every few seconds, the queue left by the first stall is what bridges the next ones, and cutting it makes every stall audible. In a simulation with 0.6 s stalls at random moments about 3 s apart, 5 minutes had 2 gaps without any limit, 35 with a 5 s window, 5 with 8 s and 2 with 10 s. Stalls that come more than about 10 s apart are treated as single ones: each costs its gap and, 10 s later, a skip.

**While the `AudioContext` is suspended** (4.4) the worklet plays nothing, so `AudioPlayer` sends it only the first 0.2 s, then keeps the newest 0.2 s itself and drops the rest. (The first 0.2 s goes out because a context that may play at once still reads `suspended` for a moment after it runs; holding sound back then would make every normal start late.) When the context runs again it sends those blocks, followed by a `keepNewest` message that makes the worklet drop what it still had from before. The sound is then the present one at once, and the 10 seconds above play no part. This covers a context that waits for the first click and one the browser suspends again later, for example for a tab in the background. A restart builds a new worklet with an empty queue. Lengths are counted in samples at the context's rate, which `AudioPlayer` sets to 48 kHz, the rate scrcpy sends.

### 4.4 Autoplay Policy

Browsers block audio playback until a user gesture, and may pause it again later: a tab in the background, or a phone call (Safari's state `interrupted`). `AudioPlayer` therefore listens on `document` for `pointerup`, `touchend`, `click` and `keydown` from `start()` to `stop()` and calls `resume()`, which does nothing while the `AudioContext` runs. Every end of a stream calls `stop()`, and Refresh builds a new player, so each stream resumes only its own sound and leaves no listener behind. The listeners capture, because the interaction handler cancels touches on the picture, so that no click follows them, and stops them at the body. Up to 0.5.13 only `click` and `keydown` counted, so a tap on the picture did not start the sound. The listeners are passive and stop nothing.

`resume()` does not touch the volume. There is no mute control today: `setVolume()` sets the gain, not the context, so sound at volume 0 stays silent whatever is clicked, and with **enable audio** cleared there is no `AudioPlayer` at all. What happens to the sound until then is in 4.3.

---

## 5. Input Pipeline

### 5.1 Touch and Mouse Input

**InteractionHandler** (base class) registers static `document.body` event listeners shared across all handler instances. Events are filtered by checking `event.target === this.tag` (the touchable canvas element). This design means only one set of body-level listeners exists regardless of how many device streams are active.

**FeaturedInteractionHandler** extends the base with two input modes, toggled via a toolbar button:

**D-pad mode** (default — d-pad icon in toolbar):
- **Left-click → DPAD_CENTER:** Sends `KeyCodeControlMessage` with keycode 23 — works in all Android TV / Leanback apps (Peacock, Netflix, etc.) that ignore touch events
- **Scroll up/down → DPAD_UP/DOWN:** One keypress per physical scroll click via fire-then-debounce (400ms cooldown absorbs hardware burst)
- **Shift+scroll → DPAD_LEFT/RIGHT:** Horizontal d-pad navigation via mouse wheel
- **Right-click → BACK:** `event.button === 2` sends keycode 4 (AKEYCODE_BACK)
- **Middle-click → HOME:** `event.button === 1` sends keycode 3 (AKEYCODE_HOME)

**Touch mode** (finger icon in toolbar):
- **Left-click → TouchControlMessage:** Tap at screen coordinates, works in touch-aware apps and games
- **Scroll → ScrollControlMessage:** 30ms throttling, i16 fixed-point encoding (`sc_float_to_i16fp`): raw tick divided by 128 (tuned for latent streams; scrcpy desktop uses /16), clamped to [-1, 1], mapped to int16 range [-32768, 32767]
- **Right-click → BACK, Middle-click → HOME:** Same as D-pad mode
- **Multi-touch simulation:** Ctrl+click creates a second mirrored touch point (Ctrl+Shift allows custom center)

**Coordinate translation** in `buildTouchOnClient()`:

1. Get canvas bounding rect
2. Translate client coordinates to canvas-relative coordinates
3. Handle aspect ratio letterboxing (adjust for black bars)
4. Scale to device screen dimensions
5. Create `Position(Point(x, y), Size(screenWidth, screenHeight))`

### 5.2 TouchControlMessage Wire Format

Total size: 32 bytes (1 type + 31 payload)

```
Offset  Size  Field
0       1     type (0x02 = TYPE_TOUCH)
1       1     action (DOWN=0, UP=1, MOVE=2)
2       4     pointerId high 32 bits (always 0)
6       4     pointerId low 32 bits
10      4     x position (uint32 BE)
14      4     y position (uint32 BE)
18      2     screen width (uint16 BE)
20      2     screen height (uint16 BE)
22      2     pressure (uint16 BE, 0x0000-0xFFFF)
24      4     actionButton (uint32 BE)
28      4     buttons (uint32 BE)
```

Pressure is normalized: browser `TouchEvent.force` (0.0-1.0) is multiplied by `0xFFFF`.

### 5.3 Touch State Validation

`InteractionHandler.validateMessage()` maintains a `Map<pointerId, TouchControlMessage>` to track active pointers. It handles edge cases:

- **Stale DOWN:** If a new DOWN arrives for a pointer that already has an active DOWN (e.g., mouseup was lost during a reconnection), a synthetic UP is injected first
- **Orphan MOVE:** If a MOVE arrives with no preceding DOWN, a synthetic DOWN is emitted
- **Mouse leave:** When the cursor leaves the canvas, all active pointers are released with synthetic UPs

### 5.4 UHID Hardware Input

UHID (User-space HID) creates virtual USB devices on the Android device via scrcpy-server's UHID control message types. This provides hardware-level input that works with any app, including those that ignore injected events. The devices belong to the scrcpy-server of one connection, so while the **UHID Input** box is ticked they are created again on each connection, once its metadata is in and the server takes control messages.

**UhidManager** orchestrates the lifecycle:
- On enable: sends `UhidCreateMessage` for keyboard (ID=1) and mouse (ID=2)
- On disable, and when the stream stops (before its socket is closed): sends `UhidDestroyMessage` for both
- When active, disables the regular touch handler and keyboard handler

**UhidKeyboardHandler:**
- Listens to `document` keydown/keyup events
- Maps browser `event.code` (e.g., `"KeyA"`) to USB HID usage codes via `CODE_TO_HID` table
- Tracks modifier state (Ctrl, Shift, Alt, Meta) as a bitmask
- Sends 8-byte keyboard reports: `[modifier, reserved, key1, key2, key3, key4, key5, key6]`
- Maximum 6 simultaneous keys (USB HID boot protocol limit)
- On detach, sends an empty report to release all keys
- When the window loses the focus or the page is hidden, sends one if a key is held: the release will go to another window. `KeyInputHandler` does the same with an up message per key. That covers the focus moving into an iframe of the page and, for `embed.html`, out to its host page. Back on the page, a repeat or a release of such a key is ignored until it is pressed again

**UhidMouseHandler:**
- Uses Pointer Lock API (`canvas.requestPointerLock()`) for relative mouse movement
- Maps `event.movementX/Y` to signed 8-bit deltas (clamped to -127..127)
- Sends 4-byte mouse reports: `[buttons, dx, dy, wheel]`
- Button state tracked as bitmask: bit 0 = left, bit 1 = right, bit 2 = middle, bit 3 = back, bit 4 = forward, the five the descriptor declares; any further button is ignored. `MouseEvent.button` counts middle before right, so `buttonBit()` (`src/app/mouseButtons.ts`) translates
- On pointer lock release, sends a zero report to release all buttons

**HID Descriptors** (in `UhidCreateMessage.ts`):
- Keyboard: Standard boot protocol descriptor (Usage Page 0x07, 8-byte reports)
- Mouse: Standard 3-axis relative device (5 buttons, X/Y movement, scroll wheel)

### 5.5 Sending Text as Key Presses

The toolbar's **send text as key presses** button calls `StreamClientScrcpy.openSendText()`, which opens `SendTextModal` and types what the user pastes there.

- **Two ways, by length:** a text of at most 200 key events (`SHORT_TEXT_KEY_EVENTS` in `textTyping.ts`; 100 small letters, 50 capitals or signs, fewer with accents) goes to scrcpy as one `TYPE_TEXT` control message. A longer one is typed piece by piece by the server. The short way has no answer, but it cannot pile up in the device's queue, and nearly every password takes it. Short texts sent one after the other share those 200 key events: the next waits, with the dialog open, until those before it are ten seconds old. On an Android 13 in a container (redroid), 100 small letters, 50 capitals and signs, and 25 accented letters, 200 key events each, arrived whole in the contacts app, each tried once. That 200 always arrive has not been shown, and none of it on a phone.
- **Why a long text does not go through scrcpy:** scrcpy injects each key event without waiting (`INJECT_MODE_ASYNC`), Android's `InputDispatcher` gives the focused app one key at a time, and it drops every event that is ten seconds old when its turn comes (`STALE_EVENT_TIMEOUT`, ten seconds from Android 5 to 16). Nobody is told. On two Android 13 devices 440 to 1,000 of 2,000 characters arrived, and keys and taps made meanwhile waited in the same queue and could be dropped too. The one scrcpy message that waits, `GET_CLIPBOARD` with the copy key, copies whatever is selected when the focus is not in a text field, and with clipboard autosync on it sends no reply.
- **On the device:** the server types a long text with Android's own `input text` (`DeviceTyper`). It hands over each key event only when the one before is dealt with (`INJECT_INPUT_EVENT_MODE_WAIT_FOR_FINISH`, from Android 5 to 16), so at most one of its keys is ever in the queue, and the command ends after the last. After a stop our `adb` ends at once, but `input` on the device still finishes the piece it has, at most 300 characters. No clipboard is involved. A tap or a key from another viewer is handled between two keys of the text: it is neither held up nor dropped, but it lands in the middle, and one that moves the focus sends the rest elsewhere. `inputTextCommand()` quotes the text for the device's shell, writes an accented letter as its dead key and the letter, as scrcpy does, keeps `%s` from being read as a space, names the stream's display, and goes round the `input` script of Android 5, which does not quote its arguments.
- **What is not known:** `input` ignores Android's answer when a key is refused, so a piece can end well although no window took it. If the window closes while text is being typed, the rest is lost. Hence "sent" in the dialog means handed to the device, and nothing more.
- **Where a text can be seen:** our own server never logs it, and passes on nothing the device prints, only fixed reasons, because the output may repeat the text. From Android 7 on a long text goes through the standard input of `adb shell`, so this machine's process list shows only `adb -s <serial> shell exec sh`. Before Android 7 `adb shell` always has a terminal, which would echo a script on standard input, so there a long text is an argument of `adb` and can be read in the process list while its piece is typed. On the device itself each piece is an argument of `input` for that time, on every version. On Android 9 and older, longer texts are written to the device's own log. Keep passwords under 50 characters there, fewer with accents. (Read in the source of 5, 6, 7 and 9; 8 by inference. 10 and later have no such line there; a manufacturer's build may differ.) A short text takes neither way.
- **In the browser:** `typeText()` (`textTyping.ts`) sends a piece on the TEXT channel and the next one only after the answer. All key events of a piece are made when its command starts, so the ten seconds count for the piece: one answered in less has lost nothing to age. The first piece has 50 key events, the next ones aim at 3 seconds by the speed of the last, with at least those 50 and at most 300 bytes: where `input` itself takes seconds to start, smaller ones would only take longer. A piece also ends between `%` and `s`, which take a command each. Sizes count key events, since a capital takes 4 and an accented letter up to 12. A piece that took ten seconds or more ends the typing, and the dialog says that characters may be missing.
- **While it is typing:** the dialog stays open, counts the characters sent, and closes when all are. **stop**, Escape and × settle it at once, without waiting for the device; the box then holds the rest, and the dialog says how many of its first characters were on their way. A second Escape or × closes it. A click beside it does nothing. A refresh or a lost connection ends the typing in the same way.
- **A stop on the server:** `{cancel: true}` on the TEXT channel, or the end of the stream, kills the `adb shell` of that viewer's piece and drops the pieces it has waiting. Pieces for one device take turns, also those of two viewers, and the next one starts only ten seconds after the start of the one cut off, whether or not the process has ended: the device may type on without adb, and by then Android drops what is left. The same goes for a piece that failed. A piece that goes on has no time limit.
- **A short text meanwhile is refused:** while a piece is being typed on the device, by whichever viewer, or in those ten seconds, a short text would land in the middle. So the page asks on the TEXT channel first, without the text, and the server answers at once from `DeviceTyper.isBusy()`. If it is busy, nothing is sent, the text stays in the box, and the dialog says to try again in a few seconds. The server itself holds back nothing that goes to scrcpy: no touch, key or text ever waits behind a text. The answer holds only for the moment it is given: two viewers who type at once can still mix their texts, even inside a piece, if another piece starts after the question.
- **A page and a server that do not match:** the server says `typesLongText` in the opening metadata. An older server does not, and it would never answer on the TEXT channel, so the page then asks it nothing, refuses a long text, says that only short ones can be typed, and points at the clipboard button. The server says `false` when it could not read the device's Android version: before 7 the standard input does not work, and from 7 on the argument would show the text for no reason. Such a server is still asked whether the device is busy, because another viewer's long text may be on its way; only one that sends no `typesLongText` at all is not. `TYPES_LONG_TEXT` in `DeviceTyper.ts` is one line that turns long texts off for every device, with the same refusal.
- **The longest text** the dialog takes is `MAX_TEXT_LENGTH` (`injectText.ts`), 100,000 characters. Change it there only.
- **Characters that are left out:** Android's virtual key map has no key for them. `unsupportedCharacters()` names them, on the composed text (NFC, so that `e` and a combining accent are sent as `é`): everything except printable ASCII, tab, newline, the accented letters made with a dead key (the list of scrcpy's `KeyComposition.java`) and `ç`, `Ç`, `ß`. The dialog shows them before sending and points at the clipboard button; the rest is still sent (`typeableText()`).
- **Keys stay in the dialog:** `KeyInputHandler` listens on `document.body` and `UhidKeyboardHandler` on `document`, both in the bubble phase, so the dialog stops `keydown` and `keyup` at its own element. A key that closes the dialog on the way down (Enter, Escape) is released outside it, so its repeats and its release are swallowed until it comes up. A key already down when the dialog opens is the reverse case (as it is whenever capture ends: `KeyInputHandler` keeps the held keys per stream and releases them in `removeEventListener()`, and a refresh does so before it closes the socket): `openSendText()` calls `KeyInputHandler.releaseAll()` and `UhidKeyboardHandler.releaseAll()`, which send the release at once to the device of every stream on the page (the dialog takes the keys from all of them), and hands the key to the dialog so that the real release is swallowed too.
- **Only while the device takes it:** the server takes no text, and drops control messages, until its control socket to the device is up (`ScrcpyConnection`), seconds after the WebSocket has opened. The opening METADATA is the first thing it sends after that, so `StreamClientScrcpy.takesControl` is set in `onMetadata()` and cleared by a refresh, a lost connection and the stop function. While it is off the toolbar button is disabled, with the reason in its tooltip, and an open dialog disables **send** and says to copy the text to keep it. It enables **send** again if the stream comes back, but nothing on the page can do that meanwhile: only the toolbar's refresh button reconnects, it is out of reach behind the dialog, and `StreamHandle` has no refresh. The stop function closes the dialog; the app's stream window runs it when the connection ends (after 4 s if it failed), `embed.html` does not.
- **On other people's pages:** the dialog shows wherever `startStream()` is called. Its class is `stream-dialog` in place of `modal` (`ModalOptions.dialogClass`), because Bootstrap and Bulma hide `.modal`, and a hidden dialog that `showModal()` has opened locks the page. `modal.css` styles both classes. The tokens it needs beyond those of `ws-scrcpy.css` are set on the dialog itself, so the page keeps its own `--font-mono` and the like.

---

## 6. Public Stream API

`WsScrcpy.startStream(container, deviceId, options)` is the canonical public API for rendering a scrcpy stream into any DOM element. It ships as three artifacts from `dist/public/`:

- `ws-scrcpy.umd.js` -- UMD bundle exposing `window.WsScrcpy`
- `ws-scrcpy.esm.js` -- native ES module with named `startStream` export
- `ws-scrcpy.d.ts` -- bundled TypeScript declarations

`embed.html` (also shipped in `dist/public/`) is a thin wrapper that reads URL parameters and calls the same library. There is one code path; the home page's own `ConnectModal` dogfoods it too.

### 6.1 UMD Usage

```html
<script src="/ws-scrcpy.umd.js"></script>
<script>
  const handle = WsScrcpy.startStream(
      document.getElementById('stream-container'),
      'ip:5555',
      {
          codec: 'h265',
          onConnect: (info) => console.log('connected:', info),
      },
  );
  // handle.stop(); // tear down later
</script>
```

### 6.2 ESM Usage

```js
import { startStream } from '/ws-scrcpy.esm.js';

const handle = startStream(container, 'ip:5555', { codec: 'h265' });
```

In TypeScript projects, point your compiler at the shipped declaration file to get typed `StartStreamOptions` / `StreamHandle` / `StreamInfo` interfaces.

### 6.3 `StartStreamOptions`

The full options interface (source: `src/app/public/types.ts`):

```ts
export interface StartStreamOptions {
    // Connection (optional — defaults to current location)
    host?: string;
    port?: number;
    secure?: boolean;
    pathname?: string;

    // Stream settings (optional — smart auto-selection if omitted)
    codec?: 'h264' | 'h265' | 'av1' | 'vp8' | 'vp9';
    encoder?: string;
    bitrate?: number;
    maxFps?: number;
    maxSize?: number;
    fitToScreen?: boolean;    // default true
    iFrameInterval?: number;  // default 2
    codecOptions?: string;
    displayId?: number;       // default 0
    stayAwake?: boolean;      // default false

    // Features
    audio?: boolean;      // default true
    keyboard?: boolean;   // default true

    // Lifecycle callbacks
    onConnect?: (info: StreamInfo) => void;
    onDisconnect?: (reason?: string) => void;
    onError?: (err: Error) => void;
}
```

**Connection**

| Field | Purpose |
|-------|---------|
| `host` | Server hostname. Defaults to `location.hostname`. |
| `port` | Server port. Defaults to `location.port`. |
| `secure` | Use `wss://` / `https://` when `true`. Defaults to `location.protocol === 'https:'`. |
| `pathname` | HTTP path prefix for the WebSocket endpoint. Defaults to `location.pathname`. |

**Stream settings** — all optional. Omit them and the library runs smart auto-selection against the device's probed encoder list, filtered by what the browser can decode. The order is H.265 → H.264 → AV1 → VP8 → VP9; see `chooseCodec()` in `codecSelection.ts`.

**VP8/VP9 sit at the tail deliberately.** They exist for devices whose encoder list has no H.264/H.265/AV1 at all — the low-end and older hardware case — so a device offering any of the mainstream three still gets one of those. ⚠️ They were originally excluded from auto-selection entirely, which meant the exact devices the feature was added for could only reach it by naming the codec explicitly, and anyone who did not know to do that got a stream that could not start. Appending them changes nothing for a device that offers a mainstream codec, because such a device never reaches the tail.

| Field | Purpose |
|-------|---------|
| `codec` | Force a specific codec: `'h264'`, `'h265'`, `'av1'`, `'vp8'`, or `'vp9'`. One this browser cannot decode gives way to H.264, or, when the browser refuses that as well, to auto-selection. |
| `encoder` | Force a specific encoder name (e.g. `'c2.mtk.hevc.encoder'`). Must be paired with a valid `codec`. |
| `bitrate` | Target video bitrate in bits per second. |
| `maxFps` | Frame rate cap. |
| `maxSize` | Pixel bound on the longest dimension (scrcpy will scale to fit). Applies only with `fitToScreen: false`. |
| `fitToScreen` | Size the stream to the browser viewport. Default `true`; while on, the viewport replaces `maxSize`. `false` without a `maxSize` still fits the viewport, so a stream never goes to native size by omission. |
| `iFrameInterval` | Seconds between keyframes. Default `2`. |
| `codecOptions` | Raw scrcpy `video_codec_options` (e.g. `profile:int=1`). An `i-frame-interval:int=…` entry here wins over `iFrameInterval`. |
| `displayId` | Device display to capture. Default `0`, the main display. |
| `stayAwake` | Keep the device awake during the stream, while it is plugged in to any charger. Default `false`. See below. |

**How `stayAwake` works (#1020).** The app owns the device's global `stay_on_while_plugged_in` setting; it never passes `stay_awake` to scrcpy-server. scrcpy's own cleanup restores the setting when *its* session ends, which would undo it for a second viewer still watching, and that cleanup does not run at all below Android 9, where the app starts scrcpy-server with `cleanup=false`. `StayAwakeManager` (`src/server/stayAwake.ts`, one per server) counts the sessions that asked, per device:

- The first one reads the device's value, saves it in `app_settings` (`stayAwakeOriginal:<serial>`), and only then sets `7` (AC, USB and wireless chargers). Each later one reads it too, and turns it on again if something has changed it meanwhile. The last one to end puts the value back. A setting that was never set reads `null`, and goes back with `settings delete`. If the value cannot be read or saved, the setting is left alone for that session and the log says so. None of this holds up the picture.
- **The value goes back only while the setting still reads the app's `7`**, because a second server, desktop scrcpy or the user can change the same setting. The look, the write and a second look are one command on the device, `[ "$(settings get global stay_on_while_plugged_in)" = 7 ] && settings put global stay_on_while_plugged_in <old value>; settings get global stay_on_while_plugged_in`, and the saved copy is cleared only when the last line of its answer is a value other than `7`. adb's own result is not enough: up to Android 6 it carries no exit code. An answer that was cut, or a device that still reads `7`, leaves the saved copy for the next try. A saved `7` is never written, only cleared.
- A device's steps run one at a time, so a session ending while another starts cannot leave the setting half way. Each start reads the setting: a value already saved wins only while the device reads `7`; anything else was set since, and is saved instead. A `7` that is there already is not written again, because another server may be putting the real value back at that moment.
- The key is the device's real serial, and nothing else, so one phone over USB and Wi-Fi is one device; the commands go to the address the session uses. The serial is the one the tracker read on the transport (`serialReadOn`); a session that starts before that read waits up to 3 s for it, then asks the device itself (`getprop ro.serialno`). **A device that reports no usable serial is left alone**: the stream runs, the setting is not touched, and the log says `stay awake not turned on for this session` with the reason. Usable means it names one device (`isUniqueSerial`), so an Android emulator, whose default serial every emulator of its version shares, is left alone too.
- **After a killed server or a dropped device** the saved copy is still there. `ControlCenter` restores it when the device comes online, once its serial has been read, unless a live session holds the device; that covers devices already connected at startup. A session without the option tries the same at its start.
- **A restore that fails is tried again on every device poll** (5 s) for as long as the device is connected (`StayAwakeManager.recoverAny`), because a device can drop and return between two polls, which then see no change. A phone connected over USB and Wi-Fi is tried at one address per poll, taking turns, so a dead transport does not block the other. A device with a step still running is passed over, so a slow adb piles nothing up. The log warns once per streak of failures. A device with nothing saved costs one settings lookup per poll and no adb command. Nothing is started while the streams are stopped, so no restore races adb being stopped or replaced; the first poll after a failed app update, or after an adb update, takes it up again.
- A graceful shutdown, an app update and an adb update each wait up to 3 s for the restores before they stop adb (section 9.1). So do an app uninstall and a Linux system service that uninstalls itself, before their helper starts, and the hand-over to a new Linux system service, before the old instance exits: the saved copy would be gone with the app's or the service's data, or left in a store the service does not read.
- **Known limits.**
  - Two servers on one device: when the one that saved the device's own value puts it back, a viewer still open on the other loses stay awake, until another stream with the option starts there.
  - `systemctl stop` of a service ends adb together with the server, so a device added over Wi-Fi can be out of reach before its value is back. It keeps the setting until a server that has the saved copy reaches it again; its own value stays saved until then, unless an uninstall deletes the saved copy first (the last limit below).
  - A device that already reads `7` with nothing saved is taken at its word. One left there earlier by another program cannot be told from one whose owner wants it.
  - Someone who sets exactly `7` themselves while a saved copy exists gets the saved value back: the app cannot tell their `7` from its own. The same goes for a second server's `7`. If the owner changes the setting while one server keeps the device awake, and a stream with the option starts on a second server after that, even if one is open there already, the first one to end can put its older value back over the owner's.
  - Uninstalling the Linux system service, or the app with its data, deletes the saved values. A device that is out of reach then, or that a service removed by another instance was keeping awake, can stay at `7` until someone changes it on the device, for example with **stay awake** in its developer options.

In the app the choice comes from **config stream** → **advanced** → **stay awake**, saved per device with the other stream settings. A `#!action=stream` link has no parameter for it but opens through the card's connect button, which applies the saved choice; `embed.html` has none either.

**Features**

| Field | Purpose |
|-------|---------|
| `audio` | Enable audio streaming. Default `true`. |
| `keyboard` | Start with keyboard capture on (default `true`): keys pressed anywhere on the page go to the device. With `false` the page keeps every key until **Capture keyboard** in the toolbar is ticked. |

**Lifecycle callbacks** — see section 6.5.

### 6.4 `StreamHandle`

`startStream()` returns a handle:

```ts
export interface StreamHandle {
    stop(): void;
    readonly isConnected: boolean;
    readonly deviceId: string;
}
```

- `stop()` closes the WebSocket, disposes the decoder and audio worklet, and empties the container. Idempotent — calling it twice is a no-op.
- `isConnected` flips to `true` when session metadata arrives and back to `false` when the stream ends (for any reason).
- `deviceId` echoes the `deviceId` argument regardless of connection success.

Calling `startStream()` a second time on a container whose stream is still running, without first calling `stop()`, throws `Error('container already has an active stream; call stop() first')`. Once a stream has ended, the container is free (6.5).

Calling it with a missing or non-string `deviceId` throws `Error('startStream: deviceId is required')` synchronously and returns no handle; `onError` does not fire for it.

### 6.5 Lifecycle Callbacks

- **`onConnect(info)`** fires once, as soon as session metadata is received. `info` contains the actual resolved `codec`, `encoder`, and `resolution` strings. Note: this fires at metadata receipt, not first decoded frame — the codebase has no first-frame signal today. This is a deliberate simplification. A future `onFirstFrame` callback would be a non-breaking addition.
- **`onDisconnect(reason?)`** fires once when the stream ends normally: the caller invokes `handle.stop()`, or the WebSocket closes with 1000, 1001 or 1005 (no code — the server's own release on a normal end). `reason` is a short human-readable string when available.
- **`onError(err)`** fires on startup failures (the device's saved settings cannot be read, WebSocket refused, this browser plays no video format the device offers, or anything else that goes wrong before the socket opens; the stream view is taken off the page first) and when the stream ends abnormally: any other close code, including the server's `4005` for a failed session (a failed start, scrcpy-server exiting, the device's video ending) and `1006` for a dropped connection. `err.message` is the close reason, or `WebSocket closed with code <N>` when there is none. An end reports to exactly ONE of `onError` and `onDisconnect`, never both — `StreamClientScrcpy.onDisconnected` decides which before it runs either, because the disconnect callback can stop the stream, and a stop is never a failure. `handle.isConnected` is `false` afterwards either way. Misuse is not a startup failure and throws synchronously from `startStream()` instead, before any callback: a missing `deviceId`, or a container that already has an active stream. When the stream fails to start, `startStream()` still returns its handle (whose `stop()` does nothing) and does not also throw, so the failure arrives once, through `onError`.
- **The container is free when either callback runs.** A stream that ends by itself, with a failure or normally, gives its container up before `onError` or `onDisconnect` is called, so `startStream()` can be called on it again from inside them. A stream that had connected leaves its last picture on the page until then: `handle.stop()` or the next `startStream()` on that container takes it off. `stop()` on the old handle afterwards does nothing to the new stream.
- **An ended stream takes no input.** Its keyboard capture, touch and UHID handlers are gone when the callback runs, whether or not the page calls `stop()`; other streams on the page keep theirs. The toolbar beside the last picture still works: its boxes say what the user wants, and take effect when **Refresh stream** connects again.
- **What is attached follows the connection.** From the moment its socket is created, a stream has UHID input if that box is ticked; otherwise touch and, if **Capture keyboard** is ticked, the keyboard. That holds while Refresh connects too, so F5 does not reload the page then. Before the first socket, while the codec is still being chosen, and after the end the page has every key. All of it is in one place, `StreamClientScrcpy.applyInput()`.
- **Refresh stream takes the container back.** A stream that had ended is running again after it: the container is marked as in use, another `startStream()` there throws, `onConnect` fires again, and its next end reports once like the first. If another stream has started in the container meanwhile, or the stream was stopped, Refresh does nothing and says so in the console.

### 6.6 `embed.html` URL Parameters

`/embed.html` is a zero-config iframe target. It reads these URL parameters, maps them to `StartStreamOptions`, and calls the library. Unknown parameters are silently ignored for forward compatibility.

| URL Param   | Type   | Default                          | Notes                                                     |
|-------------|--------|----------------------------------|-----------------------------------------------------------|
| `device`    | string | **required**                     | ADB serial or `ip:port`. Missing -> error, no stream.     |
| `host`      | string | `location.hostname`              | Server hostname.                                          |
| `port`      | int    | `location.port`                  | Parsed via `parseInt`; `NaN` falls back to the default.   |
| `secure`    | bool   | `location.protocol === 'https:'` | `"true"` / `"false"` string-to-bool.                      |
| `pathname`  | string | `location.pathname`              | HTTP path prefix for the WebSocket endpoint.              |
| `codec`     | string | auto                             | Only `"h264"`, `"h265"`, `"av1"`, `"vp8"`, `"vp9"` accepted; others ignored.|
| `encoder`   | string | auto                             | Forced encoder name.                                      |
| `bitrate`   | int    | auto                             | Video bitrate in bps.                                     |
| `maxFps`    | int    | auto                             | Frame rate cap.                                           |
| `maxSize`   | int    | auto                             | Longest-dimension pixel bound. Currently ignored: embed always fits to screen, and the viewport replaces it. |
| `audio`     | bool   | `true`                           | `"true"` / `"false"`. Server force-disables on Android 10 or older. |
| `audioSource` | string | `output`                         | `"playback"` / `"output"` / `"mic"`. `output` (default) silences device audio during the session, matching scrcpy's own default. `playback` requires Android 13+ and uses `--audio-dup` to keep device audio playing during capture. |
| `audioCodec`  | string | `opus`                            | `"opus"` / `"aac"` / `"flac"` / `"raw"`. `aac` is the documented fallback when a device's Opus encoder fails. |
| `keyboard`  | bool   | `true`                           | `"true"` / `"false"`.                                     |

`embed.html` sets `body { background: transparent }` so iframe consumers can place any background they like behind the video. A small status overlay in the top-left shows `connecting...`, then `connected <codec> <resolution>` (auto-hides after 2 s), or an error / disconnect message.

### 6.7 Internal Architecture

`StreamClientScrcpy` (in `src/app/googDevice/client/`) is the rendering engine. It handles the WebSocket connection, video demuxer, WebCodecs decoder, audio worklet, touch / keyboard / UHID input, and toolbar wiring.

The public API in `src/app/public/` is a thin typed facade:

- `types.ts` -- `StartStreamOptions`, `StreamInfo`, `StreamHandle` interfaces
- `startStream.ts` -- validates options, constructs the underlying parameter objects, invokes `StreamClientScrcpy`, returns a handle with lifecycle wiring
- `index.ts` -- re-exports `startStream` and `version` for the library bundles
- `embed-entry.ts` -- `embed.js` source: URL-param parsing + `startStream()` call + status overlay

The home page's `ConnectModal` imports `startStream` from the same TypeScript source that the library bundles are built from. This is deliberate: one code path, one set of bugs, and any regression that breaks external consumers also breaks the home page.

---

## 7. Frame-Size Monitoring

`StreamClientScrcpy` tracks the encoded size of every non-config video frame.
It exists to notice that **the picture has stopped changing** — which is not
the same thing as the stream being broken, and the difference is the whole
point of this section.

### 7.1 What is measured

```
frameSizes[]:       rolling window of 30 non-config frame sizes (bytes)
baselineFrameSize:  average of the first 30 frames (established once)
degradationCount:   consecutive windows below the threshold
```

### 7.2 What it concludes — a question, not a verdict

When the window looks empty (`looksLikeNoPicture`), the app **asks the device
whether its keyguard is up** and, if so, shows a banner over the video. It does
not act on the frame sizes alone.

Two conditions, and the second is not optional:

- **Relative** — `avg < baseline * 0.1`. Catches a stream that *becomes*
  static, i.e. the phone locking mid-session.
- **Absolute** — `avg < NO_PICTURE_FRAME_BYTES` (1000). Catches one that starts
  that way. Connecting to an already-locked phone builds the baseline out of
  black frames, so nothing can ever be "small relative to" it.

Being liberal about *when to ask* is safe: the banner is driven by the device's
answer, and an unparseable `dumpsys` reads as unlocked.

### 7.3 ⚠️ What this used to do, and why it was wrong

Until beta.82 this was a "quality protection system": the same signal was read
as proof the encoder's output had degraded, and the app forced a reconnect.

The premise was wrong. **Small frames mean the picture is not changing** — a
static app, a screensaver, a locked phone — which is a healthy stream. And the
remedy could not work: the reconnect landed on the same black screen, because
the cause was still there.

Its thresholds had been loosened twice (10s → 30s cooldown, 25% → 10%) chasing
false positives rather than questioning the idea. The user-visible result was
video that interrupted itself every ~30 seconds, fixed nothing, and explained
nothing. From issue #498's own logs, with the baseline collapsing as it rebuilt
from black frames:

```
Quality degradation detected (avg=38  vs baseline=16413), refreshing stream
Quality degradation detected (avg=13  vs baseline=19020), refreshing stream
Quality degradation detected (avg=185 vs baseline=2200),  refreshing stream
```

The automatic refresh and its `lastRefreshTime` cooldown are **gone**. See §25
for what a black picture actually means, and the measurements behind it.

### 7.4 Stream refresh (manual only)

`refreshStream()` still exists and is still wired to the toolbar button. It is
no longer called automatically.

1. Set `isRefreshing = true` (protects the touch handler from being destroyed)
2. Close the existing `ScrcpyDemuxer`
3. Stop the `AudioPlayer` and clear the reference
4. Stop and re-pause the player (clears the decoded frame queue)
5. Create a new `ScrcpyDemuxer` with the same stream URL
6. Re-wire all callbacks
7. Set `isRefreshing = false`

This starts a new scrcpy-server session, which begins with a fresh keyframe.
For recovering a stalled stream *without* a reconnect, see the decode watchdog
and `TYPE_RESET_VIDEO` in §25.2.

---

## 8. Device Probe and Codec Selection

### 8.1 Probe Flow

```
Browser                          Server
  |                                |
  |-- WS (action=probe, udid) --> |
  |                                |-- adb shell dumpsys media.player
  |                                |-- adb shell wm size
  |                                |-- adb shell wm density
  |                                |
  | <-- JSON ProbeResult ---------|
  |                                |-- WS close(1000)
```

`DeviceProbeClient` opens a one-shot WebSocket to the server. `DeviceProbe` (server middleware) runs three ADB shell commands in parallel, parses the output for encoder names (a whole dot-separated part of the name such as `avc`, `hevc` or `av1`, in any case and anywhere in the name; each name once, without `.secure` variants), screen dimensions, density, and `sdkInt` (the device's Android SDK version from `ro.build.version.sdk`: the tracker's value, or, before the tracker has read it, one `getprop` ahead of the three; 0 when the device does not say), then sends a `ProbeResult` JSON and closes. The `sdkInt` field enables downstream consumers (e.g. Control Menu) to gate audio settings by SDK version without issuing a redundant `adb shell getprop` call.

**Where the encoder list comes from.** Below SDK 28 `DeviceProbe` never runs `dumpsys media.player`; it asks scrcpy-server (`list_encoders=true`). From SDK 28 up it asks dumpsys, and scrcpy-server only when dumpsys lists no video encoder, which can happen on Android 9 and 10. If scrcpy-server cannot answer then, the probe still sends its other results.

### 8.2 Auto-Selection Algorithm

`detectBestCodecAndEncoder()` in `StreamClientScrcpy.ts` delegates the decision to `chooseCodec()` in `codecSelection.ts`, which is pure and unit-tested (the browser probe is injected):

1. **Probe the device** for available encoders
2. **For each codec in `CODEC_PREFERENCE`** (`h265` > `h264` > `av1` > `vp8` > `vp9`):
   a. Check if the device has an encoder for this codec (`encoderMatchesCodec()`)
   b. Check if the browser can decode it (`probeDecodeSupport()` — see 8.3; several candidate profile strings per codec, and a definite "no" is honored for every codec including H.264)
   c. If both pass, select this codec
3. **Pick the best encoder** for the selected codec (`pickEncoderForCodec()`): prefer any encoder that is **not** one of Android's own software codecs, falling back to the first match.
4. **Fallback:** If probe fails entirely, try browser-only detection (same preference order). H.264 is the default when the browser cannot tell (8.3) or the device names no codec we know, unless the browser refuses H.264; a codec the browser could not tell about is tried before a refused H.264
5. **Nothing left:** a browser that gives a definite "no" to every codec the device offers (after a failed probe: to every codec there is) gets no stream. `startStream()` in `StreamClientScrcpy.ts` throws `NO_SHARED_FORMAT`, "This browser cannot play any video format this device offers.", before it opens a socket, and that takes the way of every failed start: the stream window shows it, and `onError` gets it on the embed page and in the library. The configure stream modal shows it on its status line, with **connect** disabled and the device's codecs still listed; **save** stays usable, because the settings may be meant for another browser

**A saved choice comes first.** The configure stream modal stores the codec beside the video settings (`StoredVideo.codec`); `savedCodecOf()` reads it, or, for a row written up to 0.5.13, which has none, the codec the stored encoder belongs to. The card's connect button, and a stream link that opens through it (`DeviceTracker.openConnectModal`), open the stream window at once and pass the row along as `savedVideo`. Inside the window `detectBestCodecAndEncoder()` makes its one probe and puts the row through `resolveSavedChoice()`: a codec the device has no encoder for is dropped, and the algorithm above runs on the same probe result; an encoder that is gone is replaced by `pickEncoderForCodec()`; a blank encoder ("device default") stays blank; and with no probe answer, or one that lists no encoder, only the codec is sent. scrcpy ends the session on an encoder name the device does not know, so a name is sent only when the device has just listed it. A saved codec this browser cannot decode (it may have been saved in another one) is dropped too: the algorithm above runs on the same probe result, or, after a failed probe, its browser-only step. A caller that names a codec (the modal's own connect, `startStream`) is not probed and never sees the saved row; there a codec this browser cannot decode becomes H.264 with no encoder name. Only when the browser refuses H.264 as well is the device probed and the algorithm above run. A stream stopped before its socket exists (while the saved settings load, or while the probe is out) never opens one, and a toolbar refresh does nothing until the first socket exists. The modal's **save** button stays disabled until its probe has answered, because the codec lists are empty before that. Its **load** button brings back the saved video and audio settings; **reset** puts every field back to what a device with nothing saved shows, and saves nothing.

**Two things here were wrong for a long time, and both were invisible on the hardware we own:**

- **Encoder names have two spellings.** `h264`/`h265` appear as both `avc`/`hevc` and `h264`/`h265`, and the codec is not always in the middle: Qualcomm's `OMX.qcom.video.encoder.avc` ends with it, so a match on `.avc.` misses it. A Pixel 10a reports *both* `c2.android.avc.encoder` (software) and `c2.exynos.h264.encoder` (hardware); matching only `.avc.` hid the hardware encoder end to end — `DeviceProbe` dropped it before it left the server — and every h264 session silently used software. `ConfigureScrcpy` knew about `.h264.` in a private copy of the matching, which is how the divergence survived; both now share `CODEC_ENCODER_PATTERNS`, and every matcher, audio included, goes through `encoderNameHasPart()` in `src/common/encoderName.ts`.
- **Hardware detection was an allow-list of vendors** (`.mtk.|.qcom.|.exynos.|.intel.|.nvidia.`), so any SoC not on it — Amlogic especially, which is ubiquitous in Android TV boxes — fell through to a software encoder. Inverted to `isSoftwareEncoder()`, which recognizes `c2.android.*` / `OMX.google.*` and prefers anything else, so unfamiliar silicon fails safe.

### 8.3 Codec Support Probing (and the Firefox Quirk)

Firefox's `VideoDecoder.isConfigSupported()` returns a definite `false` for some H.264 profile strings it can in fact decode — `avc1.42E01E` among them. The app used to work around that by skipping the check for H.264 altogether and treating it as universally supported.

That was too blunt. It could not tell Firefox being pessimistic about one profile string apart from a machine that genuinely has no H.264 decoder, and on the latter it overrode an accurate refusal: H.264 was auto-selected, handed to a decoder that emitted nothing, and rendered as a black canvas with no error anywhere (issue #498). Firefox on Windows is where this bites, because it delegates H.264 to the operating system while bundling its own AV1 decoder — which is why AV1 keeps working when H.264 cannot.

`probeDecodeSupport()` in `webCodecsConfig.ts` replaces it. It probes several candidate strings per codec from `CODEC_PROBE_STRINGS` and returns a tri-state:

| Result | Meaning |
|---|---|
| `true` | at least one candidate reported supported |
| `false` | every candidate gave a definite no |
| `undefined` | no answer obtainable — WebCodecs absent, or every candidate threw |

Probing three H.264 profiles (baseline, main, high) absorbs the Firefox pessimism without ignoring the answer, and a throw counts as a refusal to answer rather than as a "no".

Only `false` is a no: it is what ends a stream before it starts (8.2, step 5). For `undefined` the two call sites want different fallbacks:

- **`chooseCodec()`** and **`chooseCodecWithoutProbe()`** (`codecSelection.ts`) go on to the next codec, so the preference loop in 8.2 runs out and falls through to its plain H.264 default rather than committing to a codec with even less evidence behind it. If the browser refuses H.264, the first codec it could not tell about is taken instead.
- **`filterSupportedCodecs()`** (`ConfigureScrcpy.ts`) keeps the codec on offer, so the dropdown does not hide something that might work. It resolves `CODEC_PROBE_STRINGS` up front and bails when the lookup misses, which also retires a fallback branch that could never run — `probeDecodeSupport` returns `undefined`, not `false`, for a codec absent from the table.

> **Logging note.** `ConfigureScrcpy`'s `this.TAG` embeds the device UDID, so it is externally influenced and must never sit in a `console.log` format-string position (argument 0) when substitution arguments follow — CodeQL flags that as `js/tainted-format-string`. Pass a literal format string and move the TAG into a `%s` substitution instead.

A codec that survives this check can still fail to produce frames — see [3.7 Decode Watchdog](#37-decode-watchdog).

---

## 9. Server Architecture

### 9.1 Entry Point

In production (MSI/AppImage), the Rust launcher (`ws-scrcpy-web-launcher.exe`) spawns Node as a supervised child process: `node dist/index.js`. The launcher handles restarts (exit code 75 or `.restart` marker; in local mode also a crashed server, up to 3 times in a row, the count reset once a server stays up 60 s — the installed service leaves crashes to systemd / servy), tray supervision, UAC elevation, and the operation-server for service transitions. See sections 20-21 for details. In dev mode, `npm start` runs `node dist/index.js` directly.

`src/server/index.ts` starts the server:

1. **Services:** `HttpServer` (static files, through `createStaticHandler` in `src/server/StaticFileServer.ts`) and
   `WebSocketServer` (WS upgrade handler) are started. Since 0.5.10 every static file, and the app page served for an
   in-app route (`isSpaNavigation`), carries an `ETag` built from the file's modification time and size
   (`getFileEtag`, the scheme Caddy's file server uses) with `Cache-Control: no-cache`, so a browser revalidates
   with `If-None-Match` and gets an empty `304 Not Modified` (`isNoneMatch`) instead of the bundle again. An update
   or a rebuild changes the modification time, and with it the tag. A file whose modification time is 1 s or earlier
   (a reproducible build's placeholder) gets no `ETag` and is always sent in full. `/api/*` never falls back to the
   page: a missing API path is a 404 (#964)
2. **Direct WebSocket middleware** (registered on `WebSocketServer`):
   - `ScrcpyConnection` -- handles `action=stream` (video/audio/control bridging)
   - `DeviceProbe` -- handles `action=probe` (encoder enumeration)
   - `WebsocketMultiplexer` -- handles `action=multiplex` (sub-protocol multiplexing)
3. **Multiplexed middleware** (registered on `WebsocketMultiplexer`):
   - `HostTracker` -- announces the local device tracker (this server only; there are no remote hosts)
   - `DeviceTracker` -- ADB device list broadcast
   - `RemoteShell` -- terminal access via node-pty (messages: `start`, `resize`, `stop`). Keystrokes share the channel
     with these messages, so after `start` only a text frame with a control message's whole shape (a numeric `id`,
     `type: "shell"` and a known `data.type`) is acted on; everything else is typed into the terminal as sent, a binary
     frame as a `Buffer` (node-pty on Windows cannot write the `ArrayBuffer` a multiplexed channel delivers). Rows and
     columns must be integers from 1 to 1000: a bad `resize` is ignored, a bad `start` value becomes 80 columns or 24
     rows, and a second `start` is ignored and logged. A `resize` that arrives before the terminal's first output is held
     until then (the latest wins), because node-pty on Windows would run it inside its own data event, where a throw ends
     the server. Input is held until the device's first text, because adb discards what it finds when it switches its
     terminal to raw mode. `FirstText.ts` finds that text. Blanks, control codes and escape sequences are not text (on
     Windows the console prints some of its own first), nor are adb's own lines that start with `* daemon` or
     `adb server version (`, which it prints when it has to start its server or replace one of another version. Output
     can be cut anywhere, so an unfinished sequence or line is kept for the next piece; a sequence that has not ended
     after 4 KiB ends the hold. The hold ends after 5 s or 64 KiB of input at the latest. Every one of these ends types
     what is held; only the end of the shell drops it. One frame is never held: the terminal's own answer to a device
     attributes question (`ESC [ ? digits c`), as a console host may wait for it. The shell window ends a shell by
     closing its channel; `stop` is still accepted, for a page loaded before that changed. The terminal is killed at most once, in any order of `stop`, closed connection and process exit. After
     the process has exited it is killed on Windows only, where node-pty stops its output worker thread only in `kill()`.
     That `kill()` also signals the pid, up to 5 s later, when it may belong to another process; this is accepted, because
     nothing else stops the worker. Elsewhere `kill()` does nothing but signal the pid, so it is skipped. Measured on
     Windows 11 build 26300 with node-pty 1.1.0: the console writes 16 bytes of its own even for a program that prints
     nothing, so a `kill()` that node-pty queued for the first output still runs, and leaves no process or worker behind;
     a `kill()` after a natural exit ends the worker, but the console host (`conhost.exe`) stays until the server stops.
     `RemoteShell` also listens for errors where node-pty leaves them unheard, from right after the spawn: on the output
     socket, through the terminal's own `on('error')`, and on Windows on the input socket and on the worker that reads the
     console's output. Measured, with the same versions: a large input still on its way when a shell was closed failed
     with `EOF`. The output and its worker are covered from reading node-pty's source; no run has shown them to fail. The
     log gets the code of the error, once per shell. `EIO` and `EAGAIN` of the output are left alone, as `EIO` comes with
     every ordinary exit on Linux. If the shell still runs (our own end has not taken the terminal, and no exit event is
     on its way), it is closed with code 4501, and its window shows the reason; of the measured rounds only the one in
     which the probe itself ended the console host had that. What is read on Windows is private (`_agent.inSocket`,
     `_agent._conoutSocketWorker._worker`, `_agent.exitCode`); a node-pty without one of the first two gets a warning in
     the log and a shell that works without that listener. One place stays without a listener: on Windows node-pty's
     `kill()` starts a helper process (`conpty_console_list_agent`) to ask which processes the console has, and keeps it
     in a variable of its own. If Windows refuses to start that helper, nobody hears the error, and it ends the server
     (read in the source of node-pty 1.1.0; no run has shown it)
   - `FileListing` -- file manager operations. `AdbUtils.pipeReadDirToStream` takes the names from `AdbClient.shellRaw`, not `shell`, which trims: a name may start or end with a space. `stat` is asked about each name itself; for a link, `statTarget` asks where it leads (`stat -L`, or the device's shell where `stat` has no `-L`), and the `DENT` carries that mode, size and mtime after the name, where a browser that does not know of them does not look. `ls` exits non-zero when one name cannot be read: if everything on its stderr is an `ls:` line and there are names, they are sent, then a `PART` frame (ours, not adb's; laid out as a `FAIL`) with the first reason. Any other failure is a `FAIL`. Its text comes from `adbFailureReason` (`src/server/adbFailure.ts`), which takes the command's stderr; an `AdbExecError`'s message holds the command and the server's paths, so it goes neither to the browser nor to the log, which gets the kind of the error (`describeError`). `FilePushReader` refuses an upload whose name is a folder on the device. It answers `START` when its temporary file is open and each `APPEND` when the piece is written; an error of that file fails this upload once (`onTempError`), and `FINISH` pushes only what `end()` reports as whole. A `RECV` first asks the device to open the file and for its size (`askFile`), because `adb exec-out` has neither a second stream nor an exit code: what `cat` complains about would pass for the file. `readFile` then has the command write `cat`'s exit code behind a random mark after the content, and compares the bytes with the size: more is a file being written, fewer fails, except for a file without blocks, which the kernel makes up as it is read (`/proc`, `/sys`). Over 50 MB is refused before it is read, since the server holds the whole file

**Graceful shutdown** (`gracefulShutdown()` in `index.ts`, its steps in `runGracefulShutdown()` in
`src/server/shutdownHelpers.ts`: "stop server & exit", the tray's exit, SIGINT/SIGTERM; not the exit-75 restart) first
closes every open stream with **1001 "server shutting down"** (`liveStreams.closeAllForShutdown()`,
`src/server/liveStreams.ts`), then waits up to 3 s for the stay-awake settings those streams held to go back to the devices
(`stayAwake.drain`, section 6.3; the value of a device that does not answer stays saved, and the server puts it back when it next reaches the device), then stops the
adb daemon with `adb kill-server`, then on Windows reaps whatever is left of
**the app's own adb only** (`reapStrayAdbOnWindows(config.adbPath)` in `src/server/shutdownHelpers.ts`, implemented in
`src/server/util/reapOwnAdb.ts`), then releases the services and snapshots and closes the SQLite store.
The streams go first because `kill-server` kills each session's scrcpy-server, and a session still open then took its
failure path (§11.4) and the viewer saw `stream failed: scrcpy-server exited (...)` over a stop they asked for. Closing
with 1001 (Going Away, a normal end to the browser) also releases the session, so the exit that `kill-server` causes
finds it already released.

**Once adb is stopped, it stays stopped.** While a shutdown, an app update or an adb update needs adb stopped, nothing in
the server starts it: each holds `AdbDaemonManager.keepStopped()`, taken after the stay-awake restores and before
`kill-server`. A shutdown never gives it back; an app update does when the apply fails, an adb update when the files are
replaced or that has failed. Meanwhile every adb call is refused at once with `AdbExecError('stopped')`, the clients that run
the binary themselves included (`shellSpawn`, a terminal, a file download), because an adb client that finds no server
starts one. A terminal refused this way is closed with code 4501, like one that fails, and its window shows
the reason from `adbFailureReason`. Code 4500 is a terminal process that ended with a non-zero exit code. That
can be an ordinary `exit` after a command that failed, or a lost device, so the window shows nothing for it.
A delete in the file browser that the stop kills is `unsure` (`isCutOff`); one refused before it starts is a plain failure.
(`adb --version`, which the Dependencies panel reads, is not refused: it never contacts the server.) On Windows
this also keeps `adb.exe` free during the file swap. A client that was just starting at that moment could still start a
server, so `AdbDaemonManager.stopServer()` waits up to 1 s for the clients already running to end, terminals included, kills
those that have not, waits for their exit, and then runs `kill-server` a second time. A client that does not end within a
second of the kill is logged as an error with its pid, and the stop goes on. A shutdown does all this also when the server
believes adb is down already, as long as one of its own adb clients is running: a terminal opened right after an adb update
has started adb by itself, and the stop of an adb update may still be waiting for its clients. Closing the window of a
terminal that has ended does not kill it again. Before `keepStopped()`, the next 5 s device poll could start adb again after a stop.

**What ends with the process.** `ControlCenter.release()` clears its poll timer and releases its devices, whose retries of a
failed read run for minutes. There is one start and one timer however many callers `init()` has: the service start and the
first browser's device list used to run a start each, `release()` cleared one of the two timers, and the other kept the process
alive until the 10 s exit watchdog. A signal stop now takes about 2 s, the pause `index.ts` makes on purpose. Work that
is still running can make it longer, up to the watchdog: a dependency download or install, and a network scan.

Every path that stops adb takes the first two steps, closing the streams and waiting for the restores, through one function,
`closeStreamsBeforeAdbStops()`: this shutdown, an update's pre-apply hygiene, and an adb update from the Dependencies
panel (`DependencyManager.installAdb`). Three paths in `ServiceApi` that end this instance use it as well: an app uninstall and
a Linux system service that uninstalls itself, before their helper starts (`startUninstallHelper`), and the hand-over to a new Linux system service, after the page has its answer and before
the exit. It never throws, so it cannot fail an update. The exit-75 restarts (`DependencyManager.requestRestart`, and `scheduleRestart` in
`src/server/api/restartRequest.ts`, which both a port change (`scheduleRestartForPortChange`) and Settings → Server's
**restart server** (`POST /api/server/restart`, `ServerRestartApi`, 0.5.9) go through) close the open streams the same way
before they exit, but leave adb running and do not wait for the stay-awake restores: the restarted server puts back what
was left. From that close on, the registry reports the server as stopping (`liveStreams.isStopping()`),
and a stream opened in the window before the WebSocket server is released is closed at once with the same 1001,
without starting scrcpy-server (`ScrcpyConnection.processRequest`). Three stops leave the server running, and all call
`liveStreams.cancelStop()` so that new streams are accepted again: an update apply that throws after its hygiene step
(`applyUpdate`), an adb update, once adb's files are replaced or that has failed, and an uninstall where starting the helper throws. A system service that uninstalls itself calls it as soon as the helper's start was requested: only the helper's `systemctl stop` ends it, and should that teardown fail, it must not refuse streams for good. Its `installMode` changes at the same moment. A helper program that is missing shows only later, in the log, so the config then no longer says `system-service` although the service is still there. A session released while its start is still in flight
(by this close, or by the browser leaving) stops at its next step: `start()` checks after each await
(`abandonIfReleased`), tears down what it created since the release (the listener, the adb reverse or forward, sockets
in hand), launches nothing more, and logs `Start abandoned` at info rather than `Failed to start session` at error.
Only the stream sockets get this close. The other sockets (device probe, network scan, and
the multiplexed device tracker, shell and file listing) still end with the WebSocket server's terminate: none of their
clients behaves differently on 1001 than on 1006, except the file push, which reports an interrupted upload only on an
unclean close and should keep doing so.
The reap is needed because `kill-server` can leave the daemon behind (spawned detached and outside the job object,
stuck transports, in-flight forwards). It matches **by executable path**: Windows PowerShell 5.1 (literal
`C:\Windows\System32\...` path, `PSModulePath` stripped, a fixed script with nothing spliced in) lists `adb`
processes with their paths, Node keeps those whose path equals `config.adbPath` (resolved, case-insensitive), and
each match gets `taskkill /F /PID <pid> /T`. Through beta.181 this was `taskkill /F /IM adb.exe /T`, which killed every
adb on the machine (Android Studio's, a developer's own platform-tools daemon) and dropped their devices whenever the
app exited. Other tools' adb must survive the app's exit; only the app's own daemon is the app's to stop. Every
reaper failure is logged at warn and swallowed, so it never fails the shutdown.

### 9.2 Middleware Pattern

All middleware extends `Mw` (base class):

```typescript
export abstract class Mw {
    static processRequest(ws: WS, params: RequestParameters): Mw | undefined;
    protected abstract onSocketMessage(event: WS.MessageEvent): void | Promise<void>;
    public release(): void;
}
```

The `WebSocketServer` iterates registered `MwFactory` objects and calls `processRequest()` for each incoming WebSocket. The first factory that returns a non-undefined `Mw` instance claims the connection.

A connection that sends an unreadable message is closed with code 4400 (`src/server/services/connectionGuard.ts`): a handler throws or rejects for such a message, and nothing else. The log gets one line per connection, with the size of the message and never its content. A handler catches its own failures on a message it could read, such as a shell that cannot start, because a multiplexed connection carries other channels too. That shell closes its own channel with 4501, and its window shows why; an error whose text could quote the message or hold a path is named in the log only. In a page the multiplexer skips a message it cannot read, and the browser logs the error.

### 9.3 ScrcpyConnection Lifecycle

```
Browser WS connect (action=stream, udid=xxx, videoCodec=h265, ...)
    -> ScrcpyConnection created
    -> ADB push scrcpy-server
    -> Create TCP server (ephemeral port)
    -> ADB reverse tunnel
    -> Launch scrcpy-server process
    -> Accept 3 TCP sockets (video, audio, control)
    -> Parse 76-byte video metadata + 4-byte audio metadata
    -> Send metadata JSON to browser (channel 4)
    -> Start FrameReader on video + audio sockets
    -> Forward: TCP frames -> channel prefix -> WS send
    -> Forward: WS channel 2 -> control TCP socket
    -> WS channel 6 -> DeviceTyper -> adb shell `input text`
    -> On disconnect: kill process, remove reverse, close sockets
```

### 9.4 Configuration

| Environment Variable | Default | Description |
|---------------------|---------|-------------|
| `WS_SCRCPY_WEB_PORT` | unset | Forces the exact HTTP/WS port the server listens on and reports, overriding `config.json` `webPort` (default `8000`); no walk forward when it is busy, the HTTP bind fails on it instead. Set by the Docker image (and the e2e harness). **Ignored on the Linux system service**, whose port is `config.json`'s alone (logged once at info; §19.5). `PORT` is not read. |
| `WS_SCRCPY_CONFIG` | the platform default (`resolveConfigPath`) | Path to `config.json`; a relative path resolves against the working directory, and a missing file is a startup error. There is no `ADB_PATH` variable: the `adbPath` key in `config.json` overrides the managed adb. |
| `VELOPACK_FEED_URL` | unset | Hands Velopack this feed URL as-is and skips the app's own release lookup (the manual update-flow test in `docs/RELEASING.md` and qa-harness's pinned feed use it; a plain local path is read as a folder, a URL is downloaded over HTTP). It does NOT move the Linux apply's two downloads; see the next row. |
| `WS_SCRCPY_RELEASE_URL_BASE` | unset | A test / mirror seam for the **Linux** in-app update's two downloads, the AppImage and `SHA256SUMS`. Unset, they come from `https://github.com/<githubOwner>/ws-scrcpy-web/releases/download/v<version>/<asset>`. Set, the base replaces that prefix and the layout under it stays the same: `<base>/v<version>/<asset>` (trailing slashes on the base are dropped). The SHA-256 check runs exactly as without it, against whatever `SHA256SUMS` the base serves, so a harness can drive the apply's two aborts: no entry for the asset, and a digest mismatch. The apply logs `release assets from WS_SCRCPY_RELEASE_URL_BASE=<base>` when it is set. Item 169, asked for by qa-harness for smoke row 6.2's clause G69 (`src/server/linuxUpdateAssets.ts`). |
| `WS_SCRCPY_MKCERT_URL_BASE` | unset | A test / mirror seam for every URL the mkcert path reads. Unset, the latest-release and attestation lookups go to `https://api.github.com/repos/bilbospocketses/mkcert` and the manifest and binary come from `https://github.com/bilbospocketses/mkcert/releases/download`. Set, one base replaces both prefixes and GitHub's layout stays under it: `<base>/releases/latest`, `<base>/releases/download/<tag>/<asset>`, `<base>/attestations/sha256:<digest>` (trailing slashes dropped, read on each request). It moves where the files come from, never what vouches for them: the manifest's attestation must still verify against the Sigstore public-good root and name the fork's release workflow on github.com at that exact tag, and the binary must still match the manifest, so a base can serve a genuine release or be refused. There is deliberately no seam for the trust root. The server logs `mkcert release lookups and downloads from WS_SCRCPY_MKCERT_URL_BASE=<base>` at start when it is set (host installs only; a container never manages mkcert). Item 167, which let smoke row 21.12's refusals run in the fast tier (`src/server/mkcertProvenance.ts`, `tests/e2e/mkcert-provenance.spec.ts`). |
| `WS_SCRCPY_NODE_DIST_BASE` | unset | A test / mirror seam for every URL Node.js's update path reads from nodejs.org. Unset, the release index is `https://nodejs.org/dist/index.json` and the archive `https://nodejs.org/dist/v<version>/node-v<version>-<win\|linux>-<arch>.<zip\|tar.gz>`. Set, the base replaces `https://nodejs.org/dist` and nodejs.org's layout stays under it: `<base>/index.json`, `<base>/v<version>/<archive>`, `<base>/v<version>/SHASUMS256.txt` and its signature `<base>/v<version>/SHASUMS256.txt.sig` (trimmed, trailing slashes dropped, read on each request). That is everything the path reads there. It moves where the checksum list comes from, never whether it is checked: the install still refuses an archive the list does not vouch for (§13.1), and a list not signed by one of Node's own pinned release keys (§13.1.1); there is deliberately no way to skip either check, so a mirror must serve Node's genuine signed list. The node-pty prebuilt manifest the lookup also reads (§13.3.2) is this repo's own release asset and does not move. The server logs `Node.js release index and downloads from WS_SCRCPY_NODE_DIST_BASE=<base>` at start when it is set (host installs only; a container never manages Node). It lets smoke row 9.12 offer a Node update, the one update that needs a restart, from a fixture in the fast tier (`src/server/DependencyDefinitions.ts`, `tests/e2e/dependencies-restart.spec.ts`); since M5 that fixture serves a genuine Node release, the runner's own, fetched from nodejs.org at setup (its signed `SHASUMS256.txt`, `.sig` and Linux archive), because a list no pinned Node key signed is refused. |
| `WS_SCRCPY_SKIP_BOOT_LATEST` | unset | A test seam. Exactly `1` makes the **boot** dependency pass (`checkAll({ boot: true })` in `index.ts`) skip the latest-version lookup for every dependency that is already installed; such a dependency reads status `unknown` with a null `latestVersion` until something looks it up. It never skips a dependency that is NOT installed (its install needs the answer), and it never touches "check for updates" (`POST /api/dependencies/check`), retry-install or an update's own lookup. When it skips, the boot logs `boot latest-version lookups skipped for installed dependencies (WS_SCRCPY_SKIP_BOOT_LATEST=1)` at info. Read on each boot pass; any other value is today's behavior. The fast e2e tier sets it on every server it starts (`playwright.config.ts`, `spawnServer`), because each boot otherwise spent 2-3 of api.github.com's 60 unauthenticated calls an hour on answers nothing read; the docker and device tiers do not (`src/server/DependencyManager.ts`, `SKIP_BOOT_LATEST_ENV`). |
| `WS_SCRCPY_CA_ROOT_RATE_WINDOW_MS` | unset (60000) | A test seam that lengthens the sliding window of `GET /api/tls/ca-root`'s rate limit (10 downloads per window) to this many milliseconds. A value that is not a finite number above the 60 s default is ignored, so it can make the limit stricter but never turn it off. Read on each request. The fast tier's row 21.10 sets it so its burst of eleven downloads shares one window however slowly the box runs them (`src/server/api/TlsApi.ts`, `CA_ROOT_RATE_WINDOW_ENV`; §28). |
| `DEPS_PATH` | see below | Absolute path to the dep-manager's writable folder. Resolution priority: env → `config.json` `dependenciesPath` → `<dataRoot>/dependencies/` on Windows (where `<dataRoot>` defaults to `%PROGRAMDATA%\WsScrcpyWeb\`) or `<entryDir>/../dependencies/` on Linux. Production deployments (Velopack, Docker) must set it explicitly. Dev mode on Windows resolves automatically via `<dataRoot>`; on Linux, place the repo such that `<entry>/../dependencies` is writable. Hard-fail with instructive startup error if unset and the platform fallback is unavailable. |

### 9.5 Database upgrades

`wsscrcpy.db` records its schema version in `PRAGMA user_version`, and `runMigrations` (`src/server/db/migrations.ts`) brings it up to `MIGRATIONS.length` at every open. The rule for every migration, now and later:

- **The pre-upgrade snapshot is automatic.** When the stored version is lower than the build's, `runMigrations` first writes the whole database to `wsscrcpy.db.v<from>.bak` beside it, `<from>` being the version the user is upgrading FROM (VACUUM INTO a same-directory temp file, then a rename, so the file is complete or absent). A new migration only appends itself to `MIGRATIONS`; it needs nothing extra. A brand-new database (`user_version` 0 and an empty `sqlite_schema`) and an up-to-date one take no snapshot.
- **Only the from-version is kept.** Once the new snapshot is written, every other `wsscrcpy.db.v<N>.bak` is deleted: v2 to v4 writes `v2.bak`; a later v4 to v5 writes `v4.bak` and deletes `v2.bak`. `wsscrcpy.db.bak` (the graceful-stop snapshot, §9.1) is a different file and is never touched.
- **A failed snapshot blocks the upgrade.** No migration runs; startup stops with `DatabaseUpgradeError` ("the pre-upgrade backup ... could not be written (reason). The database was not changed."). A migration that throws is rolled back and stops startup the same way, the database left at the last version that committed.
- **A newer database stops startup with a message.** A `user_version` above the build's throws `DatabaseNewerThanBuildError`: "wsscrcpy.db was written by a newer version of ws-scrcpy-web (schema vX; this build supports vY). Install that version again, or restore the pre-upgrade backup wsscrcpy.db.vN.bak in place of wsscrcpy.db." It names the snapshot beside the database with the highest N not above Y, and none if there is no such file: a lower N works because this build migrates it forward (v2 to v4 wrote `v2.bak`, then a rollback to v3), and a higher N is another downgrade.
- **Neither is corruption.** `openDatabase` rethrows both errors from its catch, so they never reach the corrupt-store recovery (move aside, restore `wsscrcpy.db.bak`, or a blank schema), which would replace an intact database with an older or empty one. The message goes to `ws-scrcpy-web.log`; the throw escapes `Config.getInstance()` at boot and Node exits 1 with the stack in `server.log`. The launcher's local mode retries a crash 3 times and then stays down; the service leaves it to systemd / servy.

**Rolling back a release that migrated the database:** stop the app, install the older version, replace `wsscrcpy.db` with `wsscrcpy.db.v<N>.bak` (N at or below the older version's schema; the newer-database message names the one to use), delete `wsscrcpy.db-wal` and `wsscrcpy.db-shm` if present, and start. Anything changed after the upgrade is lost.

---

## 10. Build and Development

### 10.1 Scripts

| Command | Purpose |
|---------|---------|
| `npm run build` | Production webpack build (output to `dist/`) |
| `npm run build:dev` | Development build with source maps |
| `npm start` | Build + run (`node dist/index.js`) |
| `npm test` | Run tests with Vitest |
| `npm run lint` | Check code style with Biome |
| `npm run format` | Auto-fix code style |

### 10.2 Stack

- **Runtime:** Node.js 24 LTS
- **Language:** TypeScript 7.x (native compiler; `dts-bundle-generator` is isolated on TS 6 for `build:types` only)
- **Bundler:** Webpack 5 (separate configs for dev/prod in `webpack/`)
- **Linter/Formatter:** Biome 2.x (replaces ESLint + Prettier)
- **Tests:** Vitest 4.x
- **Runtime dependencies:** `ws` (WebSocket server, bundled into webpack output), `node-pty` (terminal emulation, native addon)
- **Browser APIs:** WebCodecs (`VideoDecoder`, `AudioDecoder`), AudioWorklet, Pointer Lock, Canvas 2D

### 10.3 Webpack Configuration

Two separate webpack configs:
- `webpack/ws-scrcpy-web.prod.ts` -- production (minified, no source maps)
- `webpack/ws-scrcpy-web.dev.ts` -- development (source maps, faster builds)

The build produces a server bundle (`dist/index.js`) and a browser bundle (served as static files). Node.js built-ins (`net`, `crypto`, `path`, etc.) are externalized from the server bundle. The browser bundle avoids any Node.js polyfills.

**The minifier is named: terser** (`webpack/minifier.ts`, for all five configurations through `withCommon()` in `webpack/ws-scrcpy-web.common.ts`). From 5.114 on webpack uses one of its own unless another is named, and that one gave two variables the same short name: `() => ctx.reload()` became a call on another object, while the source and its unit tests were right. `BuiltByTerserPlugin` checks each production build: it shrinks every JavaScript file, as webpack first hands it over, with terser once more and compares the result with the finished file, byte for byte. A difference fails `npm run build`, so in CI and in the image build too. It does not notice a fault of terser itself, or what is done to the code before webpack puts the files together; for those, `webpack/__tests__/minifier.test.ts` builds a small source with each real configuration and runs the result. The development build is not shrunk and not checked.

---

## 11. Known Issues and Fixes

### 11.1 H.265 Coded vs Display Dimensions

**Problem:** H.265 encoders commonly align coded dimensions to multiples of 8 or 16. A 1920x1080 display produces coded dimensions of 1920x1088 (1080 rounded up to nearest multiple of 8). When the canvas was sized to coded dimensions, two issues appeared:

1. Touch coordinates sent to scrcpy-server used 1088 as the screen height, but scrcpy-server expects the actual display height (1080). Touches were rejected or offset.
2. The video had an 8-pixel black bar at the bottom.

**Fix (WebCodecsPlayer):** The canvas is always sized to **display dimensions** from scrcpy metadata (`metadataWidth`, `metadataHeight`), while `VideoDecoder.configure()` receives the **coded dimensions** from the SPS parser. This ensures touch coordinates match what scrcpy-server expects, while the decoder can handle alignment padding internally.

```typescript
const codedW = result.width || this.metadataWidth;     // From SPS (e.g., 1088)
const codedH = result.height || this.metadataHeight;
const displayW = this.metadataWidth || result.width;    // From metadata (e.g., 1080)
const displayH = this.metadataHeight || result.height;
this.scaleCanvas(displayW, displayH);                   // Canvas = display dims
this.decoder.configure({ codec, codedWidth: codedW, codedHeight: codedH, ... });
```

**`metadataWidth` is not fixed for the life of the session (item 24).** Because it is always truthy once set, it always wins that `||` — so while it held only the opening METADATA, a rotation could never change the display size: the device sent a fresh config packet with the new SPS, and the stale opening value beat it. The canvas and the touch mapping stayed in the pre-rotation orientation until the user reconnected. `WebCodecsPlayer.onSourceResize()` now replaces it from each channel-5 session packet, which is the only source that agrees with scrcpy's own video size — preferring the SPS instead would reintroduce exactly the padding bug this section exists to describe.

### 11.2 Edge H.265 Canvas Rendering

**Problem:** For an H.265 stream Microsoft Edge was seen reporting a display size of 1280x720 with a coded size of 1920x1088, and `drawImage(frame, 0, 0)` rendered only the 1280x720 part (48a4b408). The coded rect was then used as the source for every frame whose two sizes differ. For plain alignment padding (1080 coded as 1088) that leaves a strip of the canvas bare: `drawImage` measures its source in display pixels, clips a larger rect to the frame and shrinks the destination with it.

**Now** (`drawVideoFrame()`): the coded rect is used only for a difference larger than alignment padding.

```typescript
if (isAlignmentPadding(codedWidth, displayWidth) && isAlignmentPadding(codedHeight, displayHeight)) {
    ctx.drawImage(frame, 0, 0, canvasWidth, canvasHeight); // 0 to 128 extra pixels
} else {
    ctx.drawImage(frame, 0, 0, codedWidth, codedHeight, 0, 0, canvasWidth, canvasHeight);
}
```

The large-difference branch is kept for lack of a check with a real H.265 stream in Edge, not because it is proven right. Scaling the frame to the canvas was once reverted as making Edge worse (cbab0381, 880f05cb), yet a constructed 1280x720 / 1920x1080 frame in Edge and Chrome 159 on Linux paints only part of the canvas with the coded rect.

### 11.3 Touch Handler Destroyed During Stream Refresh (Race Condition)

**Problem:** When `refreshStream()` closed the old demuxer, the WebSocket `onclose` event fires **asynchronously** — after `refreshStream()` has already finished and created the new demuxer. The original fix used an `isRefreshing` flag, but this flag was set back to `false` synchronously within `refreshStream()`. The async `onclose` event from the old demuxer would then see `isRefreshing === false` and destroy the touch handler. Since `FeaturedInteractionHandler` was the only handler in the set, `unbindListeners` would also remove the `document.body` event listener entirely, making all subsequent mouse events invisible.

**Fix:** Detach the disconnect callback from the old demuxer before closing it, so its async `onclose` event cannot trigger `onDisconnected()`:

```typescript
public refreshStream(): void {
    // Detach old demuxer's disconnect callback before closing
    if (this.demuxer) {
        this.demuxer.onDisconnect(() => {});
    }
    this.demuxer?.close();
    // ... reconnect with new demuxer ...
    this.demuxer = new ScrcpyDemuxer(streamUrl);
    this.demuxer.onDisconnect(this.onDisconnected);
}
```

### 11.4 WebSocket Close Reason Exceeding 123-Byte Limit

**Problem:** When a device is offline, ADB error messages (e.g., `Command failed: adb -s 192.168.86.169:5555 push ...`) can exceed the 123-byte WebSocket close frame reason limit defined by RFC 6455. The `ws` library throws an unhandled `RangeError` that crashes the entire Node.js process. With Control Menu's auto-restart, this created a crash loop (3 crashes in 30 seconds, then give-up).

**Fix:** Truncate error messages to 123 bytes before passing to `ws.close()`, and wrap the close call in try/catch for defense in depth:

```typescript
try {
    if (ws.readyState === ws.OPEN) {
        ws.close(SESSION_FAILED_CLOSE_CODE, closeReason(err.message));
    }
} catch (closeErr) {
    log.error(`Failed to close WebSocket for ${serial}:`, closeErr);
}
```

`closeReason()` lives in `src/server/util/closeReason.ts`. It cuts to 123 bytes of UTF-8 on a character boundary; `String.slice(0, 123)` counts UTF-16 units, so a multi-byte message could still exceed the limit (`DeviceProbe.ts` used exactly that until it was switched over). `ws` throws the `RangeError` before the socket leaves OPEN, so an over-long reason does not merely lose its text: the close never happens.

Every server close site whose reason carries variable text goes through it: `ScrcpyConnection.ts` (failed start and `releaseAsFailure()`), `DeviceProbe.ts` (failed probe), `WebsocketMultiplexer.ts` (failed start, where the throw used to escape as an unhandled rejection), `WebSocketServer.ts` (the two `[WebSocket Server {tcp:<port>}]` reasons), `RemoteShell.ts` (terminal exit code), and the multiplexer channel closes in `FilePushReader.ts` and `FileListing.ts`. Constant reasons (`'Probe complete'`, `'unauthorized'`, `'session ended'`, the `Missing "udid" parameter` pair) are short ASCII and need nothing.

Multiplexer channels have no 123-byte limit of their own: `Multiplexer.close()` on a channel does not call `ws.close()`, it sends a `CloseChannel` message over the parent socket, and `Message.fromCloseEvent()` encodes the reason as UTF-8 behind a 32-bit length field. The channel sites are trimmed anyway, so a reason means the same thing on a channel as on a socket. Only the root multiplexer (id 0) forwards `close(code, reason)` to a real WebSocket, and its callers are responsible for the reason.

**Mid-stream failures use the same code (smoke row 8.27).** `SESSION_FAILED_CLOSE_CODE` (4005) also closes a session that fails after it started: scrcpy-server exiting while the session is live (`scrcpy-server exited (code N)` / `(signal S)`), and the device's video socket ending or erroring (`the device stopped sending video`). Both go through `releaseAsFailure()`, which sends the failure close and then releases; the plain close in `Mw.release()` then finds the socket CLOSING and sends nothing. A normal end — the browser closing the socket, or the server calling `release()` — keeps the bare `ws.close()`, which the browser receives as 1005. `release()` detaches the video reader and only then kills scrcpy-server, so neither of those two callbacks can fire as a failure after a normal end. Before this, every mid-stream failure ran the bare close and the browser saw 1005, a clean end, so the stream modal vanished with no reason. A deliberate server stop is not a failure: it closes each open session with 1001 "server shutting down" (`closeForShutdown()`) and releases it before `adb kill-server` runs, so the scrcpy-server exit that follows finds the session released and sends no 4005 (§9.1).

### 11.5 Firefox H.264 isConfigSupported False Rejection

**Problem:** Firefox's `VideoDecoder.isConfigSupported()` returns `{ supported: false }` for the H.264 profile string `avc1.42E01E`, despite being fully capable of decoding H.264 content. This caused the auto-detection algorithm to skip H.264 and fall back to worse options on Firefox.

**First fix (beta.75 era) — since removed.** `browserSupportsCodec()` unconditionally returned `true` for H.264, bypassing the check entirely, on the reasoning that H.264 support is universal across browsers implementing WebCodecs.

**That reasoning was wrong, and it caused issue #498.** H.264 support is *not* universal: Firefox on Windows delegates H.264 decoding to the operating system while bundling its own AV1 decoder, so a machine without an OS-level H.264 decoder — a Windows N edition lacking the Media Feature Pack, for instance — answers `supported: false` truthfully. The bypass could not tell that apart from Firefox's spurious rejection, so it overrode a correct refusal: H.264 was auto-selected, handed to a decoder that emitted nothing, and rendered as a black canvas with no error anywhere.

**Current fix (beta.77):** `probeDecodeSupport()` probes **several** H.264 profile strings and treats the codec as supported if any one of them is accepted, which absorbs Firefox's per-profile pessimism without discarding the answer. A definite `false` across every candidate is now honored for H.264 exactly as it is for every other codec. See [8.3](#83-codec-support-probing-and-the-firefox-quirk) for the full contract and [3.7](#37-decode-watchdog) for the watchdog that reports a decoder which accepts data and produces nothing.

**The general lesson:** a workaround that suppresses a capability check cannot distinguish a browser being wrong from a browser being right. Widen the probe instead of ignoring the result.

---

## 12. Release Checklist

Before building a new version of ws-scrcpy-web, check the following:

### Build-time dependencies (require recompile)

Run `npm outdated` to check all at once. Update one at a time, build + test after each.

> **These tables carry no version numbers on purpose.** `package.json` is the single
> source of truth for every npm package below, and Dependabot moves it weekly — a
> hand-copied "current version" column here is stale by construction, and was: it
> drifted across seven rows (and, in one case, listed a version *newer* than the pin)
> before being removed. Read the versions from `package.json`, or run `npm outdated`.
> What belongs here is the part a manifest can't tell you: what each package is for,
> and what breaks when you move it.

| # | Package | Purpose | Update notes |
|---|---------|---------|--------------|
| 1 | `typescript` | Type-checks the source (`tsc --noEmit`); swc does the transpile | `dts-bundle-generator` still needs the TS 6 programmatic API, so it is pinned to 6.0.3 via a scoped override |
| 2 | `webpack` | Bundles source into server and browser output | Patch updates are safe |
| 3 | `webpack-cli` | Command-line interface for webpack | Major versions usually just drop old Node support |
| 4 | `css-loader` | Processes CSS imports for webpack bundling | Major versions may need webpack config changes |
| 5 | `mini-css-extract-plugin` | Extracts CSS into separate .css files | Tied to webpack version |
| 6 | `swc-loader` (+ `@swc/core`) | Transpiles TypeScript for webpack | Transpile-only; type-safety is the separate `tsc --noEmit` |
| 7 | `tsx` | Runs the TypeScript webpack config files | esbuild-based; webpack-cli loads the `.ts` config via `tsx/cjs` |
| 8 | `@biomejs/biome` | Linter and code formatter (replaces ESLint + Prettier) | Major versions need config migration (`npx @biomejs/biome migrate`) |
| 9 | `@types/node` | TypeScript type definitions for Node.js APIs | **Must match the major of the Node runtime we actually ship** (`NODE_VERSION` in `scripts/fetch-node.mjs`), not the newest types on npm — types ahead of the runtime type-check APIs the shipped Node doesn't have. `.github/dependabot.yml` ignores majors for this package to hold the line; lift that ignore in the same PR that bumps the bundled runtime to the next even-numbered LTS |
| 10 | `@types/ws` | TypeScript type definitions for ws library | Must match `ws` major version |
| 11 | `vitest` | Test runner for unit and integration tests | Usually safe to update |
| 12 | `@xterm/xterm` | Terminal emulator rendered in the browser (Microsoft) | Major versions may have API changes affecting `ShellModal.ts` |
| 13 | `@xterm/addon-attach` | Connects xterm to a WebSocket for remote shell | Must match `@xterm/xterm` major version |
| 14 | `@xterm/addon-fit` | Auto-resizes terminal to fit its container | Must match `@xterm/xterm` major version |
| 15 | `terser` | Shrinks the JavaScript of the production build (§10.3) | `minimizer-webpack-plugin` has to use this same copy: if npm installs a second one of another version, the build's check fails |
| 16 | `minimizer-webpack-plugin` | Runs terser for webpack | Tied to webpack version; keep in step with the one webpack asks for |

### Runtime npm dependencies

The server bundle keeps every package import external (`externals: [/^[a-z@]/]` in `webpack/ws-scrcpy-web.common.ts`), so these ship as installed packages beside the bundle, not inside it. None is user-updatable.

| # | Package | Purpose | Update notes |
|---|---------|---------|--------------|
| 15 | `ws` | WebSocket server powering all browser-to-server communication | Stable, rarely updates. Check before every release. |
| 16 | `velopack` | Velopack's Node SDK, behind the in-app updater | `scripts/vpk-path.mjs` derives the `vpk` packaging CLI from this package's resolved version, so the two cannot drift. The Rust `velopack` crate in `Cargo.lock` is not tied to it: bump it in the same change. Read the upstream notes for MSI changes and check them against `scripts/msi-default-programfiles.ps1`. |
| 17 | `@sigstore/bundle`, `@sigstore/tuf`, `@sigstore/verify` | Verify the build-provenance attestation of a mkcert release before it is installed (§28.4) | Loaded with a dynamic `import()` only when mkcert is installed or updated. `createSigstoreVerifier` in `src/server/mkcertProvenance.ts` wires the three by hand, so a major bump of any of them can change an API it calls; `mkcertProvenance.test.ts` runs the genuine v0.1.0 attestation through them offline and fails if it does. |
| 18 | `openpgp` | Verify the OpenPGP signature on Node.js's `SHASUMS256.txt` and scrcpy's `SHA256SUMS.txt` before either list is read for a hash (§13.1.1) | Pinned to an exact version (LGPL-3.0+; see `THIRD-PARTY-NOTICES.md`). `src/server/verifyOpenPgp.ts` is the only caller; `verifyOpenPgp.test.ts` runs the real Node v24.21.0 and scrcpy v4.1 signatures through it offline, so a bump that changes verification fails there. A major bump: read the release notes for changes to `readSignature`, `verify` and how a key's validity at the signature's creation time is checked. |

### Runtime dependencies managed by in-app updater

These are not npm packages in the build -- they are external binaries bundled in the `dependencies/` folder and updatable by users through the app UI. Their versions don't live in `package.json`, so the table names the file that does hold each one.

| # | Dependency | Pinned in | Purpose | Update source | Update notes |
|---|------------|-----------|---------|---------------|--------------|
| 19 | `node-pty` | `package.json` (`optionalDependencies`) | Provides pseudo-terminal for ADB shell sessions in the browser | npm prebuilt binaries | Native DLL (conpty.dll + OpenConsole.exe) is ABI-locked to Node.js version. Must update together with Node.js. |
| 20 | Node.js | `NODE_VERSION` in `scripts/fetch-node.mjs` (with the per-platform sha256 pins beside it) | JavaScript runtime that runs the ws-scrcpy-web server | nodejs.org | Paired with node-pty (#19) and with `@types/node` (#9). Only use LTS (even-numbered) releases. The in-app install checks the archive against the release's `SHASUMS256.txt`, once that list's signature (`SHASUMS256.txt.sig`) checks out against a pinned Node.js release key (§13.1.1). |
| 21 | ADB (platform-tools) | unpinned — the version `repository2-3.xml` lists as current | Communicates with Android devices (push, shell, tunnel) | Google SDK | Downloads the versioned `platform-tools_r<version>-<win\|linux>.zip`, checks its size and SHA-1 against the same XML (§13.1), then extracts; on Windows the extracted `adb.exe` must also carry a valid Authenticode signature from Google LLC (§13.1.1) |
| 22 | scrcpy-server | `SERVER_VERSION` in `src/common/Constants.ts` (bundled seed), `<deps>/scrcpy-server/.version` (installed) | Runs on Android device to capture screen, audio, and accept input | Genymobile/scrcpy releases | Single binary replace via the in-app dep panel — installed version is tracked at `<deps>/scrcpy-server/.version` and read by `src/server/scrcpyServerVersion.ts`; both the UI display and the wire-protocol arg passed to `app_process` resolve from the marker. The seed promote writes the marker too, and at boot, before any probe or stream can start, `DependencyManager.repairScrcpyServerVersionMarker` (called from `index.ts`) gives a marker-less jar one: an earlier build promoted its seed without one, so the jar is identified by its SHA-256 against `SERVER_JAR_SHA256` and the marker records that version (a 4.1 jar is then offered 5.0 as an update), and a jar matching no pinned hash is replaced by the bundled seed. In a container (`Config.dockerMode`) the image owns the jar, since updates are refused there: a jar whose marker or pin names any version other than `SERVER_VERSION` is replaced by the image's seed at boot, so pulling a newer image updates the volume's server (2026-10-08). The seed itself is hashed before any copy and recorded as the version its hash names; a seed matching no pin is refused. The updater always writes the marker, and deletes the old one before it copies the jar, so a crash between the two leaves a marker-less jar for the hash lookup rather than a new jar under an old marker; what it installs is capped at `SERVER_VERSION`, which is pinned. With no marker, `getInstalledScrcpyServerVersion` identifies the jar by its hash (once per change to the file); `SERVER_VERSION` is the fallback only for a jar nothing pins, and is the ceiling of what the panel offers: `checkLatest` still asks GitHub for the newest release (so a refused lookup keeps its meaning), but reports at most `SERVER_VERSION`, and the definition is `latestIsAuthoritative`, so a server installed above it (a scrcpy release newer than the build's `SERVER_VERSION`) is offered the supported version back. Bump it, with the bundled seed and its pinned hash, only after testing a new scrcpy release against the stream parser. The bundled JAR is checksum-pinned per version and asserted by `scrcpyServerAsset.test.ts`, so the binary and the version the app reports cannot drift apart. A downloaded JAR is checked against the release's `SHA256SUMS.txt`, once that list's signature (`SHA256SUMS.txt.asc`) checks out against scrcpy's pinned key, and, for a version that pin covers, against the pin as well (§13.1, §13.1.1). |
| 23 | mkcert | unpinned — the fork's latest release, installed only once its `SHA256SUMS` carries a valid build-provenance attestation (`src/server/mkcertProvenance.ts`) | Mints the local CA and the leaf certificate for Local HTTPS (§28) | `bilbospocketses/mkcert` releases | Fetched on first use (`deferInstall`), not at boot: the Dependencies tab lists it as **Not installed** with an **install** button (status `not-installed`, 0.5.1). Its tag must be plain `vX.Y.Z`. There is no pin to bump: a new fork release installs as long as its manifest is attested by the fork's `release.yml` at that exact tag (§28.4). |

### Quick check

```bash
npm outdated
```

Shows all npm packages (1-18) with available updates. For runtime dependencies (19-23), read the pin from the file named in the table, then check the upstream release page.

---

## 13. Dependency Updater

### 13.1 Architecture

The dependency updater manages runtime dependencies (Node.js + node-pty, ADB, scrcpy-server, mkcert) through Settings → Dependencies; the home page keeps only an alert card, shown when an update is waiting. It allows users to check for updates and install them without leaving the browser.

**In a container the set is smaller and read-only.** `getDependencyDefinitions(…, { inContainer: true })` (← `Config.dockerMode`) drops every definition marked `hostOnly`. That is Node.js, because the image runs its own interpreter (the Dockerfile links `seed/node/node` to `/usr/local/bin/node`), so a copy on the volume would be downloaded and never run. It is also mkcert (since 2026-10-01), because its only job is the Local HTTPS certificate and a container has no Local HTTPS (§26.5). So a container never lists mkcert, never looks up its latest release on api.github.com, and never reports it in Error when that lookup fails; a failed lookup had failed smoke row 20.9 on a bump PR with the quota not spent. The container's list is adb and scrcpy-server. The check and update routes answer 409 there (§26.5).

**Components:**

| File | Responsibility |
|------|----------------|
| `src/common/DependencyTypes.ts` | Shared types (`DependencyInfo`, `LatestLookup`, `DependencyStatus`, `UpdateResult`) and `compareVersions()` |
| `src/server/DependencyDefinitions.ts` | Declarative config for each dependency (version sources, download URLs, platform detection) |
| `src/server/DependencyManager.ts` | Core logic: version detection, remote checking, download, extract, install, `autoInstallMissing()` first-run bootstrap primitive, never-auto-downgrade in `resolveStatus` |
| `src/server/api/DependencyApi.ts` | HTTP REST endpoints under `/api/dependencies/` |
| `src/app/client/DependencyPanel.ts` | Browser-side table UI with status badges and update buttons, and an install button for a first-use dependency that is not installed (0.5.1); announces a successful install with `DEPENDENCY_INSTALLED_EVENT` |
| `src/app/client/FirstRunBanner.ts` | Home-page banner shown when any managed dep is in `Error` state or `Unknown` with null `installedVersion` — **excluding `deferInstall` deps**, which are absent by design until first use rather than pending (the server reports them `not-installed` since 0.5.1, which the banner never matches; the `deferInstall` exclusion still covers a failed install, which reads `Error`). Offers a Retry button for offline-at-first-boot recovery. |
| `start.cmd` / `start.sh` | Launcher scripts. Handle restart after Node.js updates (via `.restart` marker at `$DEPS_PATH/.restart` and/or exit code 75). Probe `dependencies/node/` first, fall back to `seed/node/` (Velopack-bundled location) before hard-failing. |

**Every download is checked against its publisher's checksums before anything is installed** (since 2026-10-06; before that only mkcert was). `DependencyManager.update()` downloads into its private temp directory, then `verifyDownload` checks the file, and only then does `install()` run. adb's install starts by closing the open streams as a deliberate stop (section 9.1) and running `adb kill-server` on the installed binary, so a bad archive is refused before it can stop a working daemon or a stream. The checksum source is the publisher's own, fetched from the same host as the download with the short version-check retry policy:

| Dependency | Downloaded from | Checked against |
|------------|-----------------|-----------------|
| Node.js | `<nodeDistBase>/v<version>/node-v<version>-<win\|linux>-<arch>.<zip\|tar.gz>` | SHA-256 from `<nodeDistBase>/v<version>/SHASUMS256.txt`, a list signed (`SHASUMS256.txt.sig`) by a pinned Node.js release key (§13.1.1) (`nodeDistBase` is `https://nodejs.org/dist` unless `WS_SCRCPY_NODE_DIST_BASE` moves it, §9.4) |
| adb | `https://dl.google.com/android/repository/platform-tools_r<version>-<win\|linux>.zip` | exact byte size and SHA-1 of that archive name inside the `platform-tools` package of `repository2-3.xml`, the index `checkLatest` reads the version from; on Windows, also the Authenticode signature of every extracted `.exe` and `.dll` (§13.1.1) |
| scrcpy-server | `https://github.com/Genymobile/scrcpy/releases/download/v<version>/scrcpy-server-v<version>` | SHA-256 from that release's `SHA256SUMS.txt`, a list signed (`SHA256SUMS.txt.asc`) by scrcpy's pinned key (§13.1.1), and, when `SERVER_JAR_SHA256` (`src/common/Constants.ts`) pins this version, the pin too: list and pin must agree |
| mkcert | the fork's release asset | its attested `SHA256SUMS` manifest (§28.4) |

adb used to download `platform-tools-latest-<os>.zip`. That name floats, so it could drift from the version just looked up, and the index lists no checksum for it; the versioned name is what the index lists. A version that is not `major.minor.micro` is refused before any download rather than falling back to the floating name. SHA-1 is all Google publishes for platform-tools, and it is acceptable here: substituting an archive needs a second preimage of a published digest, which SHA-1's known collision attacks do not provide, and the exact size must match as well. The scrcpy-server cross-check covers a release whose list was changed after this repo vendored its JAR: such a list disagrees with the pin, and the install is refused even when the download matches the list.

Each check fails closed. A list that cannot be fetched, a list that does not name the asset, a size or hash mismatch, or a list that disagrees with the pin ends the update in `Error` with a message naming the dependency, the asset and the expected value, for example `Node.js checksum mismatch for <asset> (expected <hex>) -- refusing to install`. Nothing is installed and the temp directory is removed. There is no environment variable or flag that skips or weakens a check. The seeded scrcpy-server promoted on first run (`promoteSeedScrcpyServer`) does not download anything; it is the vendored JAR whose hash `scrcpyServerAsset.test.ts` asserts, and the promote checks the staged seed's hash against `SERVER_JAR_SHA256` before copying it. Tests: `dependencyManager.checksums.test.ts`.

### 13.1.1 Publisher signatures on the checksum lists

**Since M5 (2026-10-07), Node.js's and scrcpy's checksum lists must carry their publisher's OpenPGP signature.** A checksum list fetched from the same host as the download proves only that the download arrived intact: whoever can change one can change the other. Both publishers sign their lists, so `DependencyManager.fetchSignedChecksumList` fetches the list and its detached signature, verifies the signature over the list's exact bytes (`src/server/verifyOpenPgp.ts`, OpenPGP.js), and only then parses the list and compares the hash. The order is deliberate: a list nothing pinned vouches for is never read for a hash.

| Dependency | Signature read | Must be signed by |
|------------|----------------|-------------------|
| Node.js | `<nodeDistBase>/v<version>/SHASUMS256.txt.sig`, the binary detached signature (not the clearsigned `.asc`, so the signed bytes are exactly the list) | any of the Node.js release keys pinned in `NODE_RELEASE_KEYS`: all 29 keys of [nodejs/release-keys](https://github.com/nodejs/release-keys), the 8 active and the 21 retired |
| scrcpy-server | `https://github.com/Genymobile/scrcpy/releases/download/v<version>/SHA256SUMS.txt.asc`, armored detached, published with every release since v2.0 | `SCRCPY_RELEASE_KEYS`: Romain Vimont's key, primary `456958E85A185DD5C2D1E4E80C822B298461FA03`, which signs with its subkey `E39E2DE6A55F5AA6D8EFB79ACA01F46F18683B3D` |

Each refusal ends the update in `Error` with nothing installed, and says which it was:

- **No signature** (the `.sig`/`.asc` answers 404): `<dep> <list> for v<version> has no signature (HTTP 404 from <url>) -- refusing to install an unsigned list`. Any other non-OK answer is a fetch failure, also refused.
- **Bad signature** (unreadable, or does not verify over these bytes): `<dep> <list> for v<version>: signature does not verify (<reason>) -- refusing to install`. A file that parses but holds no packet says `(no signature packet)`; a file holding a packet that is not a signature, even beside a good one, says `(a packet that is not a signature)`.
- **Unknown signer**: `... names <fingerprint> as its claimed issuer, which is not a pinned <publisher> release key -- refusing to install`. "Claimed" because the issuer a signature packet names is read before anything is verified, so nothing has authenticated it yet. A packet naming no issuer at all (the all-zero wildcard key ID) is refused the same way: `... names no issuer key (wildcard key ID), so no pinned <publisher> release key can be matched to it`. Key IDs are matched exactly, never as wildcards, so such a packet is not handed to the first pinned key and misreported as a bad signature. Fail closed, by user decision: a new signer refuses the install until a release pins their key, and no key is fetched at run time.
- **Key not valid at signing time**: `... was signed on <date> by <fingerprint> (<owner>), a key that was not valid then (<reason>) -- refusing to install`. Validity is judged at the signature's creation time, not now, so a key that has **expired since** still vouches for what it signed while valid; that is why the retired Node keys stay pinned. A key **renewed since** does too (below). The reasons: `the key did not exist yet` (signed before the key or subkey was created), `the primary key is revoked` / `the signing subkey is revoked`, `the key had expired by then` / `the signing subkey had expired by then`, `its self-signature had expired by then, or its user ID was revoked` / `its subkey binding signature had expired by then`, `it carries no valid subkey binding signature`, `its subkey binding signature does not allow signing`, `its subkey binding signature has no valid back-signature`, `its self-signature does not allow signing`, or openpgp's own weak-key reason (an RSA key under 2047 bits, a rejected algorithm or curve).
- **No verifier**: `... the OpenPGP library could not be loaded (<reason>) -- refusing to install an unverified list`. `openpgp` is loaded on first use (a dynamic `import()`, like Sigstore in §28.4), not when the server starts, so a missing or broken package fails the update that needs it rather than the server's boot; a failed load is retried on the next check.

**A key renewed after it signed still vouches for what it signed, as under GnuPG (user decision, 2026-10-07).** openpgp 6 on its own judges a key at the signature's creation time using only the self-signatures and subkey bindings that existed then. Releasers re-self-sign their keys (to move the expiry, usually), and the key they publish keeps only the newest self-signature, so openpgp alone refuses everything signed before the renewal (`Signature creation time is in the future`); GnuPG accepts it. Measured 2026-10-07 over all 163 Node.js releases from v20.0.0 on, openpgp alone refused 53: 37 by Rafael Gonzaga's ACTIVE key `890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4` (every one up to v24.0.2, 2025-05-14, against a self-signature of 2025-06-04) and 16 of 17 by Michaël Zasso's retired key `8FCCA13FEF1D0C2E91008E09770F7A9A5AE15600` (v20.1.0 to v24.9.0, against a self-signature of 2025-12-09).

So when openpgp's strict check refuses, `verifyDetachedSignature` decides again under the renewal policy (`whyKeyWasNotValidAt` in `src/server/verifyOpenPgp.ts`), using openpgp's own primitives. First the signature packet must verify over the exact bytes, by the pinned key or subkey it names (else it is a bad signature). Then the key is judged from a self-signature, and for a subkey a binding signature, chosen like this (each kind on its own):

- **If one that verifies was made at or before the signature, the key is judged at the signing time and only then**, from the newest one valid then, which is what openpgp judges by. If none is valid then, because it had expired (openpgp counts a self-signature's or binding's own expiry as the key's), the signature is refused however the key was renewed afterwards: `its self-signature had expired by then, or its user ID was revoked` / `its subkey binding signature had expired by then`.
- **Only when every one that verifies was made after the signature** (a renewed key published with nothing but its new self-signatures) is the key judged from the **newest** of them, as GnuPG judges a key by its newest self-signature and binding. Established by measurement, 2026-10-07: GnuPG 2.4.9, given keys whose two post-dated self-signatures (or subkey bindings) disagree on the signing flag or on the key expiry, followed the newer one in all eight cases (`NO_PUBKEY` when the newer one drops the signing flag, `GOODSIG` when it restores it, `EXPKEYSIG` when the newer one sets an expiry already past).

All of these must then hold, and each is mutation-tested on both paths:

- the primary key, and the signing subkey, were created at or before the signature;
- neither was revoked at the signing time: a hard revocation (key compromised, or no reason given) counts whenever it was made, exactly as openpgp counts it, and a soft one (retired, superseded) only if made by then;
- the expiry that self-signature (or binding) sets falls after the signature, so a key that had expired when it signed is refused even if renewed later, provided the key still carries the self-signature that let it expire (which is why the refresh below never drops one);
- the key may sign: for the primary key, that self-signature's key flags; for a subkey, a valid binding signature (made at any date) with the signing flag and a valid back-signature;
- openpgp's own key requirements (minimum RSA size, rejected algorithms and curves).

A key with direct-key signatures, or not v4, is not judged under the policy (none of the pinned keys is either), so it is refused as openpgp refused it. With the policy, all 163 releases from v20.0.0 on verify (measured 2026-10-07), and all 164 when re-measured later that day with the judging rule above (one release more, published that day and verified by openpgp alone). A signature openpgp's strict check accepts is accepted as before; the second pass runs only on its refusals. Pinned as fixtures: `node-v24.2.0` (Antoine du Hamel's retired RSA key, verified by openpgp alone), `node-v24.9.0` (Michaël Zasso's retired key) and `node-v24.0.2` (Rafael Gonzaga's active key), the last two refused by openpgp alone and verified under the policy.

Every signature packet in the file must pass, so a file holding a good signature beside one by an unpinned key is refused. A successful check logs the signer: `Node.js SHASUMS256.txt for v24.21.0 signed by 5BE8A3F6... (Antoine du Hamel <...>) on <date>`.

**`WS_SCRCPY_NODE_DIST_BASE` moves where the list and signature are read from, never whose signature they need.** A mirror must serve Node's genuine `SHASUMS256.txt` and `.sig`. The key set reaches `DependencyManager` only through its constructor (`releaseKeys`), which `getDependencyManager` never passes and no environment variable or config field reaches; tests use it to pin a throwaway key (`src/server/__tests__/helpers/releaseSigning.ts`). Smoke row 9.12's fixture (`tests/e2e/dependencies-restart.spec.ts`) is such a mirror: it offers the runner's own Node version and serves that release's genuine `SHASUMS256.txt`, `.sig` and Linux archive, fetched from nodejs.org at setup, because the spawned server is the production build and no other list gets past it.

**Where the keys live and how they ship.** `src/server/release-keys/pinnedReleaseKeys.ts` is a generated module holding each armored key with its fingerprint, owner, active/retired status, source URL and fetch date. Being a module, the keys are compiled into the server bundle (`dist/index.js`), so the Velopack package, the AppImage/.deb and the Docker image all carry them with no packaging step of their own. `openpgp` itself is a runtime npm dependency, installed into the production `node_modules` like `ws`. A pinned entry whose armored key does not parse to its recorded fingerprint fails every verification against that set.

**Refreshing the keys.** `node scripts/refresh-release-keys.mjs` regenerates the module from nodejs/release-keys (README lists, cross-checked against `keys.list` and each file's own fingerprint, and warned on when missing from nodejs/node's README) and from `https://blog.rom1v.com/keys/rom1v.asc` (its fingerprint must appear in scrcpy's `doc/verify-release.md`), then prints the fingerprint diff to review. **It stores every armored key verbatim, as published** (no minimizing, no cleaning: every self-signature and subkey binding is kept), because the expired-at-signing-time refusal above can only see a lapse while the pinned copy still holds the self-signature that let the key lapse. So it **fails, writing nothing, if a fetched key lacks any self-signature or binding the currently pinned copy has** (in particular, if it has fewer), naming each one dropped; `--allow-dropped-self-signatures` pins the fetched copy anyway and prints what it drops, for use only after finding out why the publisher dropped them. That check reads the pinned copies back out of the current module, so **the refresh also stops, writing nothing, if it cannot read back an armored key for every fingerprint the module lists** (its format has changed under the script), rather than skip the check without a word. Each entry records `selfSignatures` and `subkeyBindings`, the counts the armored block carried when fetched, and `verifyOpenPgp.test.ts` checks every pinned block still carries them (`scripts/__tests__/refresh-release-keys.test.mjs` tests the refusal offline). Run it when the network-gated test below fails with "is not a pinned Node.js release key", which is what a new Node releaser looks like, or when scrcpy announces a new key; review the diff and ship the regenerated module in a release.

**The early warning.** `src/server/__tests__/releaseSignatures.network.test.ts` fetches `SHASUMS256.txt` + `.sig` for the Node.js release the updater offers right now (from the Node definition's own `checkLatest`, so the LTS and node-pty ABI filtering is the updater's, not a copy), the newest Current and the newest LTS, and the newest scrcpy release's `SHA256SUMS.txt` + `.asc`, and verifies them with the pinned keys. It is skipped unless `WS_SCRCPY_NETWORK_TESTS=1` (`WS_SCRCPY_NETWORK_TESTS=1 npm test -- releaseSignatures.network`), and reads nodejs.org, the node-pty manifest release asset and github.com's `releases/latest` redirect, never api.github.com. `.github/workflows/release-signatures.yml` runs it daily (06:17 UTC) and on `workflow_dispatch`, never on a PR, so a new signer turns that workflow red before a user's install refuses, without failing unrelated PRs.

**adb.** Google publishes no signature over `repository2-3.xml`, so the platform-tools zip is checked by size and SHA-1 only. On **Windows**, after that check and after extraction, the archive must contain `adb.exe` (else `adb.exe missing from the platform-tools archive -- refusing to install`), and **every** `.exe` and `.dll` in it, recursively and whatever the extension's case, must carry a valid Authenticode signature whose certificate subject has exactly one `CN` and one `O`, both `Google LLC` (`src/server/adbAuthenticode.ts`). Not just `adb.exe`: the whole folder is installed, and `adb.exe` loads `AdbWinApi.dll` from its own directory first, so a genuine `adb.exe` beside a substituted DLL would run the substitute. All 11 binaries of r37 (`adb.exe`, `AdbWinApi.dll`, `AdbWinUsbApi.dll`, `etc1tool.exe`, `fastboot.exe`, `hprof-conv.exe`, `libwinpthread-1.dll`, `make_f2fs.exe`, `make_f2fs_casefold.exe`, `mke2fs.exe`, `sqlite3.exe`) are signed that way. The first file that fails is the one the error names, by its path in the archive. The check is ONE run of `Get-AuthenticodeSignature`, a wrapper over the OS's own `WinVerifyTrust`, in Windows PowerShell 5.1 by its literal System32 path, over the whole list: the paths go to the child as a JSON array in an environment variable, never spliced into the script, and the answer must hold one result per file in the order asked (about 0.8 s warm, 3.5 s cold, for r37). Calling `WinVerifyTrust` directly would need a native addon. The check runs **before** `adb kill-server`, so a refused binary never stops a working daemon; any status but `Valid`, another signer, a missing `adb.exe`, or a check that cannot run refuses the install. On **Linux** there is no equivalent publisher signature: adb there is verified by size and SHA-1 alone.

Tests: `verifyOpenPgp.test.ts` (each refusal with a throwaway key, the renewal policy's acceptances and refusals with throwaway keys renewed, revoked or expired around the signing time, and the real Node v24.21.0, v24.2.0, v24.9.0 and v24.0.2 `.sig` and scrcpy v4.1 `.asc` fixtures against the pinned keys), `verifyOpenPgp.loadFailure.test.ts`, `dependencyManager.signatures.test.ts`, `adbAuthenticode.test.ts`, `dependencyManager.adbAuthenticode.test.ts`.

### 13.2 API Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/dependencies` | List all dependencies with current status (`DependencyInfo[]`, including `latestLookup`; see below) |
| POST | `/api/dependencies/check` | Check all dependencies for updates |
| POST | `/api/dependencies/:name/update` | Download and install update for named dependency |
| POST | `/api/dependencies/restart` | Restart the server (via launcher script) |
| POST | `/api/dependencies/retry-install` | Re-run `checkAll` + `autoInstallMissing`; returns `{ success, installed, stillMissing, errors }`. Used by `FirstRunBanner`'s Retry button. A first-use (`deferInstall`) dependency that is not installed (mkcert) is not in `stillMissing` and earns no "no install was attempted" error: the retry never installs it, and the banner does not count it; an `error` status from the checks still lands in `errors`. Always responds 200 regardless of `success` value — client reads banner state by re-fetching `/api/dependencies`. |

In a container, `POST /api/dependencies/check` and `POST /api/dependencies/:name/update` answer 409 `reason: unsupported` (`refuseInContainer`, §26.5): the image owns the dependency set, and a newer one arrives by pulling a newer image. `GET /api/dependencies` and `retry-install` stay open, because the first boot on a fresh volume still has to hydrate it.

**`latestLookup`** (since 2026-10-06) records how this server process's most recent latest-version lookup for a dependency ended: `{ seq, at, outcome, httpStatus? }`. `seq` counts up by one per dependency on every lookup the process makes (boot, check for updates, the lookup inside an update), `at` is when it finished, and `outcome` is `ok` (answered with a version), `refused` (the upstream answered a non-OK HTTP status, given in `httpStatus`) or `failed` (no answer, or an answer the definition rejected). It is absent until the first lookup. Every lookup goes through one helper, `DependencyManager.lookUpLatest`, so none is missed. It exists because a null `latestVersion` cannot say why it is null: a lookup api.github.com REFUSED with its rate limit is the network's state, not a fault of the app, and the panel's Latest cell then reads `refused (HTTP <status>)`, with a tooltip saying so, instead of a bare dash. Smoke row 9.4's e2e and qa-harness Arc 5 excuse a null Latest only on the refusal of a lookup their own press caused (`seq` past the value read before pressing); a separate `/rate_limit` query made afterwards had raced the hourly reset and failed 9.4 falsely twice.

### 13.3 Restart Flow

Node.js cannot replace its own running binary on Windows. The solution uses an external supervisor:

1. User clicks "Update" for Node.js in the browser
2. Server downloads new Node.js, renames running `node.exe` to `node.exe.old`, copies new binary
3. Server writes `.restart` marker at `<depsPath>/.restart` **and** exits with code `75` (the belt-and-suspenders primitive — consumers pick whichever signal fits their supervisor shape)
4. The Rust launcher (production) or launcher script (dev mode) detects either the marker OR exit code `75`, deletes old binary, relaunches
5. Browser polls `/api/dependencies` until server responds, then reloads the page

In production, the Rust launcher's supervisor loop (section 20) handles the restart. The launcher monitors the Node child's exit code and the `.restart` marker, then respawns Node automatically. In dev mode, the `start.cmd` / `start.sh` scripts provide the same loop.

On Linux, file locking is not an issue — the binary can be overwritten directly. The launcher/script still handles the restart loop for consistency.

**Supervisor integration:** the exit-75 convention means the Rust launcher, Docker `restart: on-failure`, or a systemd unit with `RestartForceExitStatus=75` can all restart the server without needing to read the marker file.

### 13.3.1 First-Run Bootstrap

Fresh Velopack installs arrive with `dependencies/` empty. SP2b adds an auto-install primitive that fills it in on first boot:

1. Launcher probe chain finds Node: `dependencies/node/` first, `seed/node/` (Velopack-bundled) fallback.
2. Server boots and runs the standard `checkAll({ boot: true })` — populates `installedVersion` + `latestVersion` for every dep (with `WS_SCRCPY_SKIP_BOOT_LATEST=1`, a test seam, `latestVersion` only for the deps not yet installed; §9.4).
3. `DependencyManager.autoInstallMissing()` runs right after: walks dep state, calls `update(name)` for any dep with `installedVersion === null && latestVersion !== null` **except those marked `deferInstall`** (mkcert — fetched on first use, so it is never downloaded at boot). Sequential (no network-saturation storm). Idempotent. Offline-tolerant (skips deps whose latest check failed — the banner path handles those). **It runs while the server is already serving**, so extraction and the copy into place must not hold the event loop: `zipExtract.ts` inflates through zlib's async API and `copyDirContents` goes through `fs.promises` file by file. The synchronous versions parked every in-flight request for the duration — 4 s measured locally, >10 s on a CI runner — and that stall, not a test wait, was behind the auth suite's intermittent 18.11 (`zipExtract.offThread.test.ts`, `dependencyManager.eventLoop.test.ts`).
4. If any **non-deferred** dep is still in `Error` or `Unknown+null-installed` after the sweep, `FirstRunBanner` renders on the home page with a Retry button. A `deferInstall` dep sits permanently with a null installed version until something needs it (status `not-installed` since 0.5.1, `unknown` before), so counting it here would have pinned the banner open forever — `DependencyInfo.deferInstall` carries that distinction to the client, and still excludes such a dep in `Error` after a failed install. Click → `POST /api/dependencies/retry-install` → re-runs checkAll + autoInstallMissing → banner re-polls state and hides on success.

In practice, Node ships via Velopack seed (never null), scrcpy-server seed-promotes from `<install>/current/seed/scrcpy-server/` to `<deps>/scrcpy-server/scrcpy-server` on first run (idempotent — falls back to network download from Genymobile if the seed is absent), and ADB is the only dep that always downloads on first run.

> **v0.1.10 architectural correction:** pre-v0.1.10, `scrcpy-server` was bundled into `dist/assets/scrcpy-server` via a webpack `import` and `checkInstalled` returned `SERVER_VERSION` unconditionally. The dep updater wrote to `<deps>/scrcpy-server/` but no runtime code read from there — it was a load-bearing-but-invisible bug. v0.1.10 makes the runtime path the source of truth: `DeviceProbe.serverFile()` and `ScrcpyConnection.serverFile()` resolve via `Config.dependenciesPath`, `checkInstalled` does an `fs.existsSync` against that path, and `DependencyManager.promoteSeedScrcpyServer()` covers offline first-run installs by copying the seed in from the Velopack image (anchored at `__dirname` to handle the `<base>/current/` layout).

### 13.3.2 Option D — Node version gating against node-pty prebuilts

`nodejs.checkLatest()` filters candidate Node LTS releases by whether our node-pty prebuilt manifest (published by SP1/SP1b at GH Releases, cached at `dependencies/node-pty/manifest.json`) has coverage for the major's ABI. Mechanics:

- `NODE_LTS_ABI: Record<number, string>` maps Node major → `process.versions.modules` ABI string. Hardcoded table in `DependencyDefinitions.ts` (20 → 115, 22 → 127, 24 → 137). Add new majors as the prebuilt matrix ships them.
- For each LTS release from `nodejs.org/dist/index.json` (`<base>/index.json` under `WS_SCRCPY_NODE_DIST_BASE`, §9.4), look up its major's ABI. If that ABI is in `Manifest.coveredAbis`, keep it. Else drop it.
- Return the newest surviving candidate.
- If `loadManifest()` returns null (first-run corner case), fall back to unfiltered newest LTS with a WARN.

**Never-auto-downgrade:** if `compareVersions(installedVersion, filteredLatest) > 0` (a user on a Node major that fell out of the matrix), `resolveStatus` keeps status `UpToDate` with an INFO log — we never suggest an "update" that would go backward.

### 13.4 Dependencies Folder Structure

```
ws-scrcpy-web/                           -- installFolder (depsPath parent)
  dependencies/                          -- survives Velopack app updates
    node/                                -- node.exe / node (dep-manager writes here)
    adb/                                 -- ADB platform-tools (adb, fastboot, etc.)
    node-pty/                            -- SP1b two-source resolver cache
      manifest.json                      -- latest prebuilt coverage
      v{version}/{platform}-{arch}[-{libc}]/pty.node
    .restart                             -- transient marker (server → launcher)
  seed/                                  -- Velopack-shipped Node fallback (SP3)
    node/                                -- probed only when dependencies/node/ is empty
  dist/
    assets/
      scrcpy-server                      -- bundled by webpack, updatable via the UI
    index.js                             -- server entry
  start.cmd                              -- Windows launcher
  start.sh                               -- Linux launcher
```

**Key invariants:**
- `dependencies/` is the dep-manager's canonical writable location. It survives Velopack app updates.
- `seed/` is shipped by the Velopack installer as a fallback Node (read-only from the app's perspective, refreshed on every Velopack app update).
- Dev mode running `node dist/index.js` from the repo resolves dependencies the same way an MSI install does — via `<dataRoot>/dependencies/` on Windows (where `<dataRoot>` defaults to `%PROGRAMDATA%\WsScrcpyWeb\`), via `<entryDir>/../dependencies/` on Linux. The launcher's `paths.rs::compute` and the server's `resolveDependenciesPath` produce the same result on Windows; tests in `config.depsPath.test.ts` lock that contract.

### 13.5 Adding a New Managed Dependency

To add a new dependency to the updater:

1. Add a new `DependencyDefinition` entry in `src/server/DependencyDefinitions.ts` with:
   - `hostOnly: true` if the container image provides it itself, so a container never lists, checks, downloads or offers to update it (Node.js, which the image provides, and mkcert, which a container never uses)
   - `checkInstalled()` -- how to detect the installed version
   - `checkLatest()` -- how to check for the latest version online
   - `getDownloadUrl()` -- platform-aware download URL
2. Add an install handler in `DependencyManager.ts` for the new dependency, and a checksum source in `verifyDownload` (§13.1). A name with no checksum source is refused, so a new dependency cannot install unverified by omission.
3. The UI and API automatically pick up new definitions -- no frontend changes needed

---

## 14. Home Page Architecture

The home page (`http://localhost:8000`) is a single-page view with three sections on one scrollable page. No navigation system -- everything is visible at a glance.

**Page layout:** All content is wrapped in a `.page-container` that fills the window at every width inside a 24px side gutter (`padding: 56px 24px 0`), so the section borders never touch the window edge; device cards wrap into as many columns as fit. Page structure is created in `src/app/index.ts` in fixed order before `HostTracker.start()` to prevent race conditions across browsers.

**Theme toggle:** A sun/moon button in the top-right corner switches between dark (default) and light themes. First paint follows the OS `prefers-color-scheme`; once the settings cache warms (after the localStorage→SQLite migration runs in `onload`), the stored theme applies and the DB is authoritative. The preference persists per-user in the SQLite store via `SettingsApi` (`user_settings['theme']`), not localStorage. Themes use the `data-theme` attribute on `<html>` with CSS custom properties. Colors match the Control Menu project palette.

**Components:**
- `src/app/client/ThemeToggle.ts` -- theme initialization and toggle button
- `src/style/app.css` -- theme color variables (`[data-theme="dark"]` and `[data-theme="light"]`)

**Design tokens (both themes):** New work on the home page should reach for these named variables rather than hardcoding hex values. Each is defined in both theme blocks in `app.css` so switching themes Just Works. Dark-mode values are in parentheses after light-mode.

| Token | Purpose | Light | Dark |
|---|---|---|---|
| `--text-color` | Primary text / headings | `#212529` | `#e0e0e0` |
| `--text-color-light` | Secondary / helper / placeholder text | `#495057` | `#a8a8a8` |
| `--section-border-color` | Outer frame around home-page sections | `#8f959d` | `#5a5a5a` |
| `--device-border-color` | Inner card outlines, input borders | `#c0c6cc` | `#444444` |
| `--button-border-color` | Default button border (neutral) | `#c0c6cc` | `#444444` |
| `--success-color` | Outlined green actions + badges | `#15803d` | `#4ade80` |
| `--success-hover-bg` | Hover fill for outlined green | `rgba(21, 128, 61, 0.1)` | `rgba(74, 222, 128, 0.1)` |
| `--danger-color` | Outlined red actions + badges | `#b91c1c` | `#f06c75` |
| `--danger-hover-bg` | Hover fill for outlined red | `rgba(185, 28, 28, 0.1)` | `rgba(240, 108, 117, 0.1)` |
| `--warning-color` | Outlined amber badges (`.dep-warn`) | `#b45309` | `#fbbf24` |
| `--info-color` | Outlined blue badges (`.dep-info`) | `#0969da` | `#60a5fa` |
| `--accent-color` | Primary interactive blue (input focus border, connect/primary buttons, file-browser selection, `:focus-visible` ring) | `#5b9aff` | `#5b9aff` |
| `--accent-rgb` | RGB triplet for accent `rgba()` tints — `rgba(var(--accent-rgb), 0.1)` | `91, 154, 255` | `91, 154, 255` |
| `--danger-rgb` | RGB triplet for danger `rgba()` tints | `185, 28, 28` | `240, 108, 117` |
| `--success-rgb` | RGB triplet for success `rgba()` tints | `21, 128, 61` | `74, 222, 128` |
| `--modal-divider` | 1px hairline divider in modals / list rows | `rgba(0, 0, 0, 0.08)` | `rgba(255, 255, 255, 0.08)` |
| `--border-muted` | Muted border (e.g. the service-op spinner ring) | `rgba(0, 0, 0, 0.2)` | `rgba(255, 255, 255, 0.2)` |

All action-button pairs on the home page (`.discovery-connect-btn` + `.discovery-dismiss-btn`; `.sleep-wake-btn.state-off` + `.state-on`; `.disconnect-btn`) use the outlined treatment — transparent bg, colored border + text — and pull their colors from `--success-color` / `--danger-color` so light mode gets legible contrast automatically. The status pills in the Dependencies section (`.dep-ok` / `.dep-warn` / `.dep-info` / `.dep-error` / `.dep-unknown`) use the same pattern, with the shared `.dep-badge` rule declaring `border: 0.5px solid currentColor; background: transparent;` — each status only needs to set its text color, and the border matches automatically via `currentColor`.

The subnet cheat sheet (`public/help/subnets.html`) is a standalone HTML page served from `/help/subnets.html`. It defines its own local `--bg` / `--panel` / `--text` / `--muted` / `--accent` / `--border` variables keyed on `[data-theme="dark"]` / `[data-theme="light"]`, and runs a small inline script at the top of `<head>` that reads `ws-scrcpy-web-theme` from localStorage and applies `data-theme` before the first paint so the cheat sheet matches whatever theme the user left the app on — no flash.

The certificate-subject explainer (`public/help/certificate-subject.html`, 0.5.3) is built the same way: the same inline theme bootstrap (byte for byte, pinned by `src/common/__tests__/certificateSubjectHelp.test.ts`), the same local tokens, no external resources, and the same copy step (`CopyHelpDirPlugin` copies the whole `public/help/` folder). It is served from `/help/certificate-subject.html` by the static handler, behind sign-in when login is on, exactly like the cheat sheet. Every `h2` and each OS subsection of section 4 carries a stable `id` (`4-installing-a-certificate-establishing-trust`, `windows`, `macos`, `linux`, `ubuntu-debian`, `fedora-rhel`, `android`, `ios-ipados`, `firefox`), because the Local HTTPS tab links straight to section 4.

### 14.1 Connected Devices

Rendered by `DeviceTracker` via WebSocket updates from `ControlCenter`. The server polls `adb devices` every 5 seconds (`ControlCenter.POLL_INTERVAL`). Devices appear automatically when ADB detects them.

**One caller does not wait for the next tick.** A completed pairing calls `ControlCenter.refreshNow()` (§14.2.7), because the poll interval is the difference between "Paired and connected." and the device row actually appearing — up to 5 seconds in which an empty list reads as failure. `refreshNow` is a no-op when no instance exists or tracking has been released, it cannot reject (`pollDevices` catches everything), and it neither resets nor re-arms the interval, so an overlap with a scheduled tick simply diffs to nothing.

**Card layout:** CSS grid with `auto-fill` columns (minimum 340px). Active devices have a green left border accent; offline devices have red with reduced opacity. Tracker header shows "Connected Devices [hostname]".

**Card structure:** Each device card contains three sections separated by subtle divider lines:

1. **Info table** -- full-width table with aligned label column:
   - Model (smart dedup: skips manufacturer if model already starts with it)
   - Device ID (the ADB serial/IP:port)
   - Android version + action buttons (disconnect + sleep/wake, right-aligned via rowspan)
   - SDK version

2. **"opens in overlay" section** -- all action buttons in a single section. All modals use native `<dialog>` with `.showModal()` via the `Modal` base class (`src/app/ui/Modal.ts`):
   - `configure stream` -- codec/encoder selection modal (own line). Escape, backdrop click, and X all dismiss.
   - `shell` -- ADB shell terminal modal (xterm.js + node-pty). Escape and backdrop click blocked (both are valid terminal actions). X button shows "End the shell session?" confirmation when a session is active. Wider sizing (`clamp(500px, 90vw, 1600px)`) and taller (`min-height: 600px`). A `ResizeObserver` on the terminal's container fits xterm to it and sends a `resize` message when the rows or columns changed; the server resizes the PTY to match (`RemoteShell`, §9.1). The body's height is fixed for now, so in practice only the columns change.
   - `list files` -- opens ListFilesModal: modern file browser inside a native `<dialog>`. Breadcrumb path navigation with clickable segments, sortable columns (name/size/date, dirs always first), selection with checkboxes and select-all (only files on screen can be selected, counted or acted on: every place that takes the list away, for a load, a failure, the icon size picker or an error, goes through `clearList()`, which also moves `loadSeq` on so that a late answer is dropped; while there is no listing, `placeholder` is the one row shown instead, "loading..." or why the folder did not open, which a sort or the filter leaves in place; a `LIST` ends with its channel's close, where code 1000 is success and a `FAIL` before it, another code, or a `STAT` closed with no answer is a failure, in `endUnanswered` and `endLoad`; a `PART` before the close is none, and its reason is shown above the files, in `.list-files-partial`), bulk operations in footer (upload/delete/download), single-file actions on hover (download/delete), drag-and-drop upload with progress rows (an upload keeps the folder that `getPath()` gave at the drop, the one being opened if there is one: its row is shown there only, and its end reads only that folder again; the end of a delete, its folder and one opened inside what was deleted), one footer message for all transfers that fail until none is running any more (`describeTransferFailures`), configurable icon sizes (16-32px via localStorage preference with picker on first open), 6 SVG file type icons (folder/file/image/video/audio/text), an arrow on links (an `Entry` made from a followed link is a folder or a file, and `isSymbolicLink()` as well), a frame of fixed height so that the second click of a double click does not land on the backdrop, client-side filename filter, delete via `POST /api/devices/files/delete` REST endpoint with always-confirm (`assertDeletablePaths` refuses a protected root, and whatever lies directly in one of the `MOUNT_FOLDERS`, a whole SD card or USB drive, by the path in the request; not covered are drives one level deeper, such as `/storage/external_storage/sda1`, as some TV boxes may have them; `deleteCommand` in `src/server/goog-device/deleteOnDevice.ts` by the real one: in one shell command on the device it goes into the folder that holds the item, asks the kernel where that is through `/proc/self/cwd`, reads the number of any user of the phone in it as 0, as the list has it, and runs `rm` from there on the bare name, so that nothing can be moved or linked in between; anything but its `deleted` is a failure, and an answer that never came is `unsure`, which the footer calls `delete not confirmed`; the server sets the call no time limit, and the footer says `deleting N items on the device...`, also beside a message, until the request ends: a browser or a proxy that gives up on it, seen as a lost request, a 502 or a 504, is `no answer from the server; the device may still be deleting`). The FSLS channel is kept through the icon size picker, with the transfers on it; a lost one is let go of, with its upload handler and drop listeners, in `releaseConnection`, which closing the dialog uses too, and `connectAndLoad` makes a new one when a folder is opened. The channel is created at once, not when the socket opens, because a multiplexer without a channel closes its socket. Uses two-level multiplexing: root mux → FSLS channel → command sub-channels (STAT/LIST/RECV). Escape, backdrop, and X all dismiss; confirm if transfers active. Header includes a size-picker button (via `Modal.addHeaderButton()`) alongside the theme toggle. Row layout: `[check][icon][name][actions][size][date]` — the actions column is a reserved-width container (`calc(var(--file-icon-size) * 2 + 20px)`) with `visibility: hidden`/`visible` children so size/date never shift on hover or between file rows (2 buttons) and folder rows (1 button). Action buttons are SVGs sized via `--file-icon-size`, matching the file-type icons. The column header is `position: sticky; top: 0` inside the scrollable `.list-files-body` (with a matching inner `.list-files-rows` container) so the header and rows share the same scroll viewport width — prevents column mis-alignment when a scrollbar appears.
   - `connect` -- opens ConnectModal: full stream experience (video + toolbar + audio + UHID + touch) inside a native `<dialog>`. Uses the codec, encoder and audio settings saved for the device in the configure stream modal, checked against a fresh device probe (8.2); with no saved codec, or one the device can no longer encode or this browser cannot decode, it auto-detects the best codec/encoder. Escape and backdrop blocked (UHID keyboard capture). X button disconnects. Home page stays visible behind dimmed backdrop. `StreamClientScrcpy` renders into the modal body via a `container` parameter instead of `document.body`. Two entry paths: "configure stream" → pick settings → "connect" opens ConnectModal; or "connect" directly with the saved or auto-detected settings.

**Stream links (#995, 0.5.12).** The connect anchor's href, `#!action=stream&udid=<id>&player=<player>` (`BaseDeviceTracker.buildLink`), is also a link that opens that stream: a page loaded from it (a pasted link, a bookmark, a link on another page, a ctrl/cmd/shift- or middle-click on connect, which keep the browser's new-tab meaning) opens the stream over the home page with no click. `src/app/googDevice/client/streamDeepLink.ts` reads the id from the hash at load and on `hashchange`; `DeviceTracker.buildDeviceRow` hands it each connected device's connect button (`offer`), and the matching one opens through `openConnectModal`, the click's own path, so only the id comes from the link. Rules: the id matches the transport id or `ro.serialno` (a Wi-Fi bookmark naming the serial survives an address change); a device is offered only once `devicePropertiesRead` (its SDK level is set), because the server's first `device`-state record goes out before `getprop` answers, with no name, serial binding or SDK; the link is followed once and dropped from the address bar with `history.replaceState`; a link for a device whose ConnectModal is already open (`dialog.connect-modal[data-udid]`) opens no second one. There is no confirmation for a link from another site (decided together, 2026-11-03): the stream shows only in the viewer's own tab, it needs a secure page like any stream, and a personal dashboard of device links is the use case. The login page (`AuthGate`) keeps the hash through sign-in. Smoke 8.33 and 18.24.

**Action buttons:** The Android/SDK rows share a rowspan cell containing a flexbox wrapper with up to two buttons:

- **Disconnect** -- shown only for network-connected devices (serial contains `:`). Calls `POST /api/devices/disconnect`. On the next poll cycle (5s), `ControlCenter` detects the device is gone, broadcasts a disconnect state update via WebSocket, and removes the device from its maps. The client-side `BaseDeviceTracker.updateDescriptor()` splices disconnected devices from the descriptors array, and `buildDeviceTable()` re-renders without them -- the card disappears.
- **Sleep/Wake** -- shown for all devices. Displays "turn off" (red) when awake, "turn on" (green) when asleep, "checking..." (gray) while state is unknown. Clicking calls `POST /api/devices/sleep-wake` with the opposite action. State is tracked server-side and pushed to browsers via WebSocket -- see section 17.

Both buttons are built via DOM manipulation (not the `html` template tag) because the template's XSS protection escapes raw HTML strings.

**No interface selection:** The interface dropdown was removed, and so was the automatic pick that replaced it. Every stream goes to this server, which reaches the device over adb (`StreamClientScrcpy.buildStreamUrl()`), so which network interfaces a device reports does not change where the browser connects. A USB-only device gets a connect link like any other. The picked interface used to ride in the connect link as a `ws=` parameter, with an `action=proxy-adb` URL as the fallback for a device with no interface; nothing ever dialed either, and the server's proxy handlers went in the April 2026 fork cleanup.

**Removed legacy features:**
- Interface dropdown, and later the automatic pick that replaced it (no interface selection remains)
- Server PID button (was a no-op -- server lifecycle is managed by `ScrcpyConnection`)
- "WebCodecs" link label (renamed to "connect")
- "opens in new tab" section (all buttons unified into single "opens in overlay" section)

**Modal system:** All modals use native HTML `<dialog>` element with `.showModal()`, inheriting from the abstract `Modal` base class (`src/app/ui/Modal.ts`). This provides: top-layer rendering (no z-index conflicts), automatic focus trapping, built-in `::backdrop` for dimming, pointer event blocking on the underlying page (no manual scroll lock needed), and the `cancel` event for Escape key handling. Styling is in `src/style/modal.css` with glassmorphism effects and `@starting-style` CSS transitions for both open and close animations (pure CSS, no JS timing). Each modal controls its dismiss behavior via overridable hooks (`onEscapeKey`, `onBackdropClick`, `onCloseButtonClick`). A click on the backdrop counts only if its press did not begin inside the dialog, as it does when text is selected with the mouse and let go outside. Current modals: `ConfigureScrcpy` (settings, all dismiss vectors), `ConnectModal` (stream experience, escape/backdrop blocked), `ShellModal` (terminal, escape/backdrop blocked, close confirmation), `ListFilesModal` (file browser, all dismiss vectors, confirm if transfers active), `SendTextModal` (text to type on the device, all dismiss vectors; opened and owned by `StreamClientScrcpy`, which closes it when the stream stops, section 5.5). **Header controls:** all headers expose a `.modal-header-controls` flexbox container (`gap: 40px`) holding a theme toggle button (sun/moon icon) and the close X — the page is inert behind `showModal()` and the main theme toggle is unreachable, so each modal gets its own (`themeToggle: false` leaves it out: `SendTextModal` does so on `embed.html`, because the button saves the server-wide theme). Subclasses can inject their own header buttons via `protected addHeaderButton(btn)` on the base class, which inserts at the **far left** of the controls so the theme toggle and X stay adjacent on the right for consistent UX across modals (used by ListFilesModal for its size-picker ⊞ button). The theme button reuses the home-page `.theme-toggle` style, but `modal.css` resets its `position: fixed; top: 12px; right: 12px; width/height/border-radius` so the button actually flows inside the header controls flex container instead of floating at the viewport corner. `StreamClientScrcpy.start()` accepts an optional `container` parameter — when provided, the stream renders into that container instead of `document.body`, and `setBodyClass('stream')` is skipped. ConnectModal passes `this.bodyEl` as the container. The `start()` method returns a `{ instance, stop }` object; ConnectModal stores the `stop` function and calls it in `onBeforeClose()`. Server disconnect triggers an `onDisconnect` callback that auto-closes the modal.

### 14.2 Available Network Devices

A two-channel discovery model: **mDNS** advertisement (modern devices) plus a **TCP port-5555 sweep** (older devices that don't advertise mDNS — e.g. pre-Android-11 tablets with wireless debugging enabled on a fixed port). A scan is driven from a configuration dialog rather than running as a one-shot action.

**User flow:**

1. Click **scan network** -> `ScanNetworkModal` opens.
2. Dialog shows the auto-detected gateway subnet plus any user-added subnets (restored from the per-user settings store via `SettingsService.loadGlobal()` → `scanSubnets`, not `localStorage`). In a container nothing is proposed as detected: the server answers `{ container: true }` (below) and the dialog shows `CONTAINER_SCAN_NOTE` instead, asking for the LAN subnet and naming `network_mode: host` for mDNS.
3. User can add subnets via `AddSubnetModal` (CIDR, bare IP, or IP range), edit an existing row via the **✎** icon (opens `AddSubnetModal` in edit mode with the current value pre-filled), or remove via **×**.
4. If the combined scan size exceeds 2,048 hosts, `LargeSubnetWarningModal` prompts for confirmation with a per-subnet breakdown.
5. Scan streams over a WebSocket; hits render as cards under "Available Network Devices" with an optional name input and Connect button.

A **manually add** button sits next to **scan network** and opens an inline form (IP / port / optional label) for the "I just need to add one specific address" case. Reuses `POST /api/devices/connect`.

#### 14.2.1 HTTP Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/devices/scan` | **Legacy.** Kept as a REST compatibility shim returning mDNS-only results with the pre-rewrite behavior. External consumers that pre-date `/ws-scan` still work. Each hit's `label` and `model` are resolved as for a `/ws-scan` hit (§16.1). It records the address of a device already on record only, since any other serial is just advertised and may be made up, and never takes an address from a device that is named by it. |
| GET | `/api/devices/scan/subnet` | Returns the auto-detected gateway subnet as `{ cidr, hostCount }`, or `null` if detection failed. Called by `ScanNetworkModal` on open. **In a container it returns `{ container: true }`** without detecting anything: a bridge container's only interface is docker's own (`172.17.0.0/16`, 65,534 hosts, measured), which is never the subnet the devices are on. |
| POST | `/api/devices/connect` | JSON body `{ address, serial?, label? }`. `address` is validated by `isConnectAddress` (HOST / HOST:PORT / bracketed IPv6 — the shapes `adb connect` documents) and a malformed one is a 400 that does not echo the input. On success, label is persisted keyed by both `ro.serialno` AND MAC (see 14.2.3), and every successful connect, named or not, records the address the device answered at against its `ro.serialno` (`DeviceStore.claimAddress`). A `serial` that is really an address (a TCP hit posts `serial = address`) is ignored and `ro.serialno` is looked up instead; an mDNS hit's is only a hint until the device tracker has read the device. An empty `label` withdraws a name an earlier try for the address sent, and `nameSaved: false` in the answer says that the name sent, an empty one included, could not be saved (§16.4). When the lookup fails, or answers empty or with a serial many devices share, a typed name is held and filed once the device tracker has read the device: under its serial, or under its adb transport when it has none of its own (§16.1). |
| POST | `/api/devices/disconnect` | JSON body `{ address }`, validated by the same `isConnectAddress`. A successful disconnect drops any name still waiting on that address for its serial (§16.1). |
| GET | `/api/devices/labels` | All labels as `{ key: label }` where key is serial, MAC, or the adb transport of a device with no serial of its own. |
| PUT | `/api/devices/labels` | `{ serial, label }`, where `serial` is the card's key: the serial, or the adb transport (`10.0.0.5:5555`) of a device with no serial of its own. Empty label deletes. The copy filed under the MAC recorded for that serial (`DeviceStore.getMac`) is renamed or deleted with it; a transport has none (§16.1). A transport whose device has not been read yet is waited for as in `/api/settings/device`, then answered `503` with `Retry-After: 1`; a placeholder serial that is not itself a live transport is a `400`. |
| GET | `/api/devices/screen-state` | `?udid=ip:port` -> `{ awake, locked }` from one shell round trip (`dumpsys power > mWakefulness` + `dumpsys window > isKeyguardShowing`, both grepped on-device). `locked` drives the stream window's lock banner — Android will not capture the keyguard, so a locked device is otherwise indistinguishable from a broken stream (§25.1). Parser: `src/server/deviceScreenState.ts`. |
| POST | `/api/devices/sleep-wake` | `{ udid, action: 'sleep'|'wake' }` -> sends keyevent 223/224, re-checks after 500 ms. |
| POST | `/api/devices/screenshot` | `?udid=` -> `image/png`, the device's full framebuffer from `adb exec-out screencap -p`, with no file left on the device. Behind the right-click on the stream's screenshot button. POST only (405 otherwise), so an image tag on a page served from another port cannot trigger it. Main display only: `displayId` is optional and anything but 0 is a 400, because a scrcpy display id is not the id `screencap -d` takes. One capture per device at a time (409); adb is killed when the client disconnects, after 20 s without any output, or past 32 MiB, and the device stays taken until the killed adb has exited (if no exit shows within 20 s, the log says the end is not proven and the device is freed). Text printed before or after the PNG (Android 14+ warns on several displays) is cut off and logged; output with no complete PNG, walked chunk by chunk from IHDR to IEND, is a failure. A failure is a 502 with a fixed message, and the detail goes to the server log only. Handled by `src/server/api/ScreenshotApi.ts`, registered **before** `DeviceDiscoveryApi`, which 404s any `/api/devices` route it does not know. |

#### 14.2.2 Scan WebSocket (`/ws-scan`)

Path exported as `SCAN_WS_PATH` in `src/common/ScanMessage.ts`. All message shapes live in that file as well.

**Client -> server:**

| Type | Fields |
|---|---|
| `scan.start` | `subnets: string[]` (raw user-typed strings — server re-parses via `SubnetParser`) |
| `scan.cancel` | (none) |

**Server -> client:**

| Type | Fields |
|---|---|
| `scan.started` | `totalHosts, totalSubnets, startedAt` |
| `scan.progress` | `checked, total, foundSoFar` (emitted every `scanProgressInterval` checks) |
| `scan.hit` | `source: 'mdns' | 'tcp', address, serial, name, label` |
| `scan.draining` | (none) — fires after `scan.cancel` while in-flight probes wind down |
| `scan.complete` | `found` |
| `scan.cancelled` | `found` |
| `scan.error` | `reason, details?: [{ subnet, error }]` |

Lifecycle: `scan.started -> [progress | hit]* -> (complete | draining -> cancelled | error)`. Late-joining spectators receive a snapshot of current progress + hits on connection.

#### 14.2.3 Server-Side Components

| File | Purpose |
|---|---|
| `src/server/mw/ScanMw.ts` | WebSocket middleware. `ScanMw.attach(ws)` is registered at `SCAN_WS_PATH` in `src/server/index.ts`. Handles client messages, proxies to `NetworkScanner`, and removes its message handler on any close transition (clean or abnormal) to avoid listener leaks. |
| `src/server/network/NetworkScanner.ts` | Singleton orchestrator. State machine `idle -> scanning -> draining -> idle`. Bounded-concurrency probe pool sized by `scanConcurrency`. Cancel drains in-flight probes instead of killing them. Emits the full server message stream plus snapshot replay for mid-scan reconnects. |
| `src/server/network/AdbHandshakeProbe.ts` | Single-socket CNXN handshake probe: TCP connect -> write CNXN -> read reply header -> close. Replaced an earlier two-socket path (`adb connect` for liveness then `adb disconnect`) that older embedded adbd stacks (notably the SM-T550) silently dropped on the second connection. CNXN packet matches AOSP byte-for-byte: version `0x01000001`, `max_data` `0x00100000`, full `host::features=shell_v2,cmd,stat_v2,...` banner, byte-sum `data_check` (the field is misnamed `data_crc32` in the AOSP struct — historical). Successful replies (`CNXN` or `AUTH`) are logged as hits. **Close behavior:** confirmed-ADB hits are shut down with `socket.end()` (FIN) plus a 250 ms safety-net `destroy()`, so adbd sees a clean teardown; closed-port and timeout paths call `destroy()` immediately to stay fast. The RST-on-probe behavior it replaced caused intermittent `adb connect` failures right after a scan — embedded adbd treated the abort as an in-progress session and refused new connections for its cleanup window. |
| `src/server/network/SubnetDetector.ts` | Gateway subnet auto-detection with a three-level fallback: (1) parse `route print` (Windows) / `ip route` (Linux) for the default route, filtering Windows' synthetic `On-link` and `0.0.0.0` rows; (2) enumerate RFC1918 interfaces and pick the first usable; (3) return null. Exposed via `GET /api/devices/scan/subnet`. |
| `src/server/network/MacResolver.ts` | ARP-cache lookup after probe traffic primes the table: `arp -a <ip>` on Windows, `ip neigh show to <ip>` on Linux (2s command timeout). Returns a lowercase colon-normalized MAC or `null`. Stateless — each `resolveMac()` call spawns the OS command fresh. **Skipped in a container** (`DeviceDiscoveryApi.connect()`, `Device.backfillMac` and the scanner's `resolveMac` wiring): `ip neigh` is not in the image, and through docker's NAT it could not see a LAN device anyway, so a label there is keyed by serial alone. |
| `src/server/db/DeviceStore.ts` | Per-user label persistence (the `device_labels` table in `wsscrcpy.db`, keyed `(user, serial)`), reached via `Config.getInstance().db.devices`. The store is a per-user keyed map — the **dual-key storage** is a call-site pattern in `DeviceDiscoveryApi.connect()`: on a successful network connect, the label is written under *both* the device's real serial (`getprop ro.serialno`) and its MAC (resolved via `MacResolver`), and the connect address is recorded against the real serial with `claimAddress` (its MAC with `recordMac`, so a rename or clear on the card reaches the MAC copy). Scanner hit lookup is `resolveHitIdentity` in `src/server/network/scanIdentity.ts` (order in §16.1). Also owns the shared `devices` observed-metadata table. |
| `src/server/api/DeviceDiscoveryApi.ts` | HTTP endpoint handler (scan, scan/subnet, connect, disconnect, labels, screen-state, sleep-wake). |
| `src/server/api/pendingLabels.ts` | In-memory hold for a name typed at connect when `getprop ro.serialno` failed: keyed by adb transport and user, applied by `Device.fetchDeviceInfo` or the next successful connect, dropped on disconnect or after 10 minutes (§16.1). |
| `src/server/api/deviceKeyFor.ts` | The key a device's stream settings and name are filed under, for `SettingsApi` and the labels PUT: the serial read on a transport, or the transport itself; waits for a live transport's first read (§16.1). |
| `src/server/AdbClient.ts` | `mdnsServices()`, `connect()`, `disconnect()`, plus `parseMdnsOutput()` and `parseSerialFromMdnsName()` parsers. mDNS display name normalizes to `adb-{parsedSerial}` format across `_adb._tcp` and `_adb-tls-connect._tcp` service types. |
| `src/common/SubnetParser.ts` | Input parser used in both client (live validation) and server (re-parse on `scan.start`). Accepts CIDR (`192.168.1.0/24`, prefix `/16` to `/32`), bare IP (treated as `/32`), long-form range (`192.168.1.10-192.168.1.50`), and shorthand range (`192.168.1.10-50`). Range cap: 65,536 literal addresses. When a range aligns to a subnet boundary (first IP ends in `.0` and/or last IP ends in `.255`), the host generator skips those network/broadcast addresses, matching CIDR expansion exactly — so `10.0.0.0-10.0.255.255` yields 65,534 scannable hosts, identical to `10.0.0.0/16`. |
| `src/common/ScanMessage.ts` | Shared message types + `SCAN_WS_PATH` constant. |

#### 14.2.4 Client-Side Components

| File | Purpose |
|---|---|
| `src/app/client/NetworkDiscoveryPanel.ts` | Panel header (scan / manually add buttons), the manual-add inline form, the results grid, and — mounted at `.discovery-pairing-mount`, right after the manual-add form — the "Pair a new device" section (§14.2.7) with its own QR/code toggle, status line and follow-up action. Owns `.discovery-info` — the empty-state card below the grid. On scan start, the default info text is swapped out and `ScanProgressChip` mounts there; on chip dismiss, the default text is restored (guards against overwriting an error message that may already be in place). Scan-card `Connect` failures render the server's `result.message` inline via `.discovery-card-result` (same pattern as the manual-add form's `.discovery-manual-result`) — previously the button just silently re-enabled with no feedback. |
| `src/app/client/ScanNetworkModal.ts` | Primary configuration dialog. Lists the gateway subnet and any user-added subnets, each with a host count and annotation. User subnets carry a stable monotonic ID so the **✎ edit** path can target by ID rather than index (which can drift on edit). Pencil opens `AddSubnetModal` in edit mode with `initialValue` pre-filled; × removes. Start-scan button is disabled when total host count is zero, fires `LargeSubnetWarningModal` when > 2,048, otherwise hands off to `NetworkDiscoveryPanel.startScanWs()`. Subnet list persisted to `localStorage` under key `ws-scrcpy-web:scan-subnets`. |
| `src/app/client/AddSubnetModal.ts` | Add-or-edit dialog. Accepts `{ onSubmit, mode?: 'add' \| 'edit', initialValue?: string }`. Edit mode re-titles to "Edit Subnet", switches the button to "save", pre-fills the input, and re-runs validation so a valid pre-filled value leaves save enabled immediately. Live validation via `parseSubnetInput`; error messages embed a clickable link to the subnet cheat sheet when relevant. |
| `src/app/client/LargeSubnetWarningModal.ts` | Fires when combined scan size > 2,048 hosts. Shows total host count + per-subnet breakdown, user confirms or cancels. Nested-modal readability handled by a CSS `:has()` rule in `src/style/modal.css` that makes the topmost stacked dialog use a fully opaque frame (instead of compounding the glassmorphism of both layers). |
| `src/app/client/ScanProgressChip.ts` | Lifecycle chip with four states: `scanning`, `draining`, `complete`, `cancelled`. Full-width inside its slot with `min-height: 32px` so all three label states occupy the same footprint regardless of which child button (cancel / × / none) is visible. `setScanning` is a no-op after the chip leaves `scanning` state — prevents stale `scan.progress` messages arriving during drain from resurrecting the scanning label. Drain label holds for a minimum 1200 ms before transitioning to `cancelled` (the real drain can complete in ~300 ms, which is too fast to read). Auto-dismisses 5 s after `complete` / 10 s after `cancelled`, via the `onDismiss?` callback restoring the panel's default info text. |
| `public/help/certificate-subject.html` | What a TLS certificate's subject is (ip address vs hostname), and section 4's per-device install steps (Windows, macOS, Linux, Android, iOS / iPadOS, Firefox). Opens in a new tab from the Local HTTPS tab: the line under the certificate subject links to the top (its `how this works ↗` link since 0.5.5), the line under **download ca certificate** to `#4-installing-a-certificate-establishing-trust` (`install guide ↗`). Same back-link and theme bootstrap as the cheat sheet. |
| `public/help/subnets.html` | Subnet/CIDR cheat sheet. Opens in a new tab from `ScanNetworkModal` (the "New to CIDR?" link) and from `AddSubnetModal` validation-error messages. Back-link uses `window.close()` so the tab actually closes instead of navigating the new tab back to the app (which would accumulate stale tabs on repeat cheat-sheet visits). |

Both help pages theme themselves before paint from `?theme=light|dark` in their own URL, falling back to the OS's `prefers-color-scheme`; both link the app's `../favicon.png`. They are static files with no access to the server's settings DB, where the app has kept its theme since it stopped using `localStorage` (`ThemeToggle.ts`), so the app's links pass the theme along: every link to a help page goes through `src/app/client/helpLink.ts` (`themeHelpLink`), which writes the current `data-theme` into the query ahead of any `#hash` and rewrites it again on `click`, `auxclick` and `contextmenu`, because the theme can change while a dialog holding the link stays open. Until 0.5.5 the pages read a `ws-scrcpy-web-theme` localStorage key nothing wrote any more, and so always opened dark.

#### 14.2.5 Config Tuning Knobs

Defaults in `src/server/Config.ts`, overridable via env var or `config.json` keys:

| Key (config.json) | Env var | Default | Purpose |
|---|---|---|---|
| `scanConcurrency` | `SCAN_CONCURRENCY` | 64 | Max in-flight TCP connects in the probe pool. **Capped at 512** by the file-descriptor budget below; a higher value is brought down and logged. |
| `scanTcpTimeoutMs` | `SCAN_TCP_TIMEOUT_MS` | 300 | Per-host TCP connect timeout. |
| `scanAdbConnectTimeoutMs` | `SCAN_ADB_CONNECT_TIMEOUT_MS` | 5000 | CNXN handshake reply timeout — needs headroom for slow embedded adbd stacks. |
| `scanProgressInterval` | `SCAN_PROGRESS_INTERVAL` | 10 | Hosts checked per `scan.progress` emission. Lower = more frequent UI updates, higher = less WS chatter. |

Precedence for all four is env var → per-user store (`app_settings`) → `config.json` → default. (The `config.json` column was parsed but never read until beta.105; a scan key in the file did nothing.)

**File-descriptor budget.** The server is one process, and on Linux its open-file limit is whatever it inherits — systemd's `DefaultLimitNOFILE` (1024 soft) for a service, the shell's `ulimit -n` (1024) for a desktop launch — shared by the HTTP listener, every WebSocket, adb's sockets, the SQLite store, the log, and the subnet scan, which holds `scanConcurrency` connects open at once. `src/server/fdBudget.ts` makes that explicit: the worst case it derives (16 tabs, 16 streamed devices, a scan at the cap) is 768 descriptors; `SERVICE_NOFILE_LIMIT` is 4096, and `MAX_SCAN_CONCURRENCY` is 512. The service unit writes `LimitNOFILE=4096` (`SystemdClient.ts`), the Linux launcher raises its own soft limit to the same number before spawning Node so a desktop run inherits it (`launcher/src/spawn.rs`, pinned to the TypeScript constant by `fdBudget.test.ts`), and `Config` clamps `scanConcurrency` to the cap wherever it came from. Windows has no per-process fd rlimit and needs none; Docker's default `nofile` ulimit is 1048576.

#### 14.2.6 Diagnostic Scripts

Useful when touching the probe path — kept in-tree for ADB-protocol debugging.

| Script | Purpose |
|---|---|
| `scripts/dump-cnxn.js` | Prints the CNXN packet we send in hex, for byte-level comparison against a real adb capture. |
| `scripts/test-probe-single.js <host> [port]` | Fires one single-socket CNXN probe and reports the reply (`CNXN` / `AUTH` / timeout) plus round-trip time. Cheapest reproduction tool for older-Android regressions. |

**Requirement:** Devices must have wireless debugging (Settings -> Developer options) enabled and be on the same local network. mDNS discovery works on standard home networks; TCP port-5555 sweep works even on networks where mDNS is blocked or the device doesn't advertise.

#### 14.2.7 Wireless Pairing

An Android 11+ device on a secure wireless-debugging port refuses an unpaired client at the TLS handshake — `AdbHandshakeProbe.parseCnxnReply` recognizes this as an `STLS` reply and reports `{ isAdb: true, requiresPairing: true }`, but there is no notification on the device to react to: pairing is client-initiated, from the phone's own Settings → Developer options → Wireless debugging → **Pair device with…** screen, never offered to an incoming connection. This section covers pairing itself; discovery and connect are 14.2.1-14.2.6.

**The two-service dance.** Android advertises two *different* mDNS service types over the device's lifecycle, and they are not two views of the same thing:

- `_adb-tls-pairing._tcp` — advertised only while the phone's pairing screen is open (QR or code). This is what a QR-mode session polls for.
- `_adb-tls-connect._tcp` — advertised once the device has paired with *some* client and is ready to accept an authenticated connection.

**The pairing port and the connect port are unrelated ephemerals — never infer one from the other.** Measured on one device across sessions: pairing came up on 41415 and the connect port on 37571 one day, 43777 a different day. Nothing about the pairing port predicts the connect port, so `PairingService.pairAndConnect` does not try: `adb pair`'s success line carries a `guid` (`Successfully paired to 192.168.86.190:41415 [guid=adb-5C061JEA327610-bo0E0q]`, parsed by `parsePairGuid` in `AdbClient.ts`), and that guid is matched against the `name` field of the freshly-seen `_adb-tls-connect._tcp` services to find the right one. Only if no service names the guid does it fall back to matching by IP address; matching "the only connect service on the network" is never attempted; a device that could not be resolved either way is reported as `paired-not-connected` rather than a failure — the pairing itself succeeded and is durable.

**`AdbClient.pair()` is a redaction boundary.** `AdbExecError` (the general adb-failure type) builds its message by joining the full argv, which for `adb pair <address> <code>` includes the one-time pairing password — so letting that error propagate anywhere near a log would put the password in it. `pair()` therefore never lets the original error out: it catches everything `exec()` throws and re-raises a `PairingError` that carries only a failure kind (`timeout` / `refused` / `unknown`) and a fixed message, no args and no cause chain. Every catch site above it in `PairingService` follows the same rule — an error from an *unaudited* path (not `PairingError`) is logged as the fixed string `'pairing failed'`, never `.message`.

**The pairing code travels as an argv element to the spawned `adb pair` process, and that exposure is not only transient.** Any tool that reads process arguments (Task Manager's command-line column, `ps aux`, `/proc/<pid>/cmdline`) can see it for the life of that one call — but on a host with process-creation command-line auditing turned on, argv is *written down* at spawn: Windows Security event 4688 with the command line included, Sysmon Event ID 1, Linux auditd `execve`, or EDR process telemetry. On those hosts the code is persisted in a log indefinitely and may be shipped off-host to a SIEM, so the honest statement is "potentially permanent and off-host on any managed endpoint", not "seconds, local". The app does not write those logs, but it does cause them. This is accepted, not overlooked: the code is single-use and worthless the moment `adb pair` returns, because adb has already exchanged keys by then, and the `host:port` recorded in the same line is an ephemeral pairing port with no replay value. It is reversible — driving `adb pair <host>` through stdin would keep the code out of argv entirely — which needs stdin support in `AdbClient.exec`. The code's validity window differs by mode — a QR session's password is only good for the 180 s scan window described below, while a typed pairing-code session's code lives as long as the phone's own pairing screen keeps it valid, a window this side of the connection has no say over.

**The 180 s TTL bounds the scan, not the whole pairing, and only for a QR session.** `PAIRING_TTL_MS` applies only while a session is in `awaiting-scan` — the state a QR session starts in, waiting for the phone's pairing screen to advertise `_adb-tls-pairing._tcp`. A typed pairing-code session never enters `awaiting-scan` at all — it starts straight in `pairing`, because the address is already known — so the TTL does not apply to it in any form; its expiry is governed entirely by the phone's own pairing screen. A QR session that found its device moves on to `pairing`/`connecting`, where each further step has its own independent adb timeout instead. `expired` is therefore final and only ever reachable from `awaiting-scan` — see `PairingSession.isExpired` and the state list in `src/common/PairingStatus.ts`.

| File | Purpose |
|---|---|
| `src/server/pairing/qr.ts` | Vendored zero-dependency QR encoder (byte mode, ECC level M, versions 1-10), ported from Project Nayuki's MIT-licensed reference implementation — kept as source rather than an npm dependency so the runtime dependency count stays at 2. See `THIRD-PARTY-NOTICES.md`. |
| `src/server/pairing/PairingSession.ts` | Pure state machine for one pairing attempt: its secret, its deadline, and where it got to. States: `awaiting-scan \| pairing \| connecting \| paired \| paired-not-connected \| failed \| expired`. |
| `src/common/PairingStatus.ts` | The shared `PairingState`/`PairingStatus` types, imported by both the server and the browser — the only shape a pairing session's status crosses the wire as. |
| `src/server/pairing/PairingService.ts` | Drives one session at a time: hands out the QR payload, polls adb's mDNS list every `POLL_INTERVAL_MS` (1 s) for the exact service name it advertised, pairs, then auto-connects. |
| `src/server/AdbClient.ts` | `pair()` (the redaction boundary above) and `parsePairGuid()`. |
| `src/server/api/PairingApi.ts` | Four admin-gated routes under `/api/devices/pair` — `qr`, `code`, `status`, `cancel`. Registered **before** `DeviceDiscoveryApi`, which otherwise 404s anything under `/api/devices` that it doesn't own itself. |
| `src/server/network/AdbHandshakeProbe.ts` | `parseCnxnReply`'s `STLS` branch — see above. **Still nothing reads `requiresPairing`, and nothing can:** the TCP probe only ever knocks on port 5555 (`NetworkScanner`), where an Android 11+ device answers `AUTH` or nothing at all, so the `STLS` branch is unreachable from the scan path. The flag a scan hit actually carries is `mayNeedPairing`, derived from the mDNS SERVICE TYPE instead — `_adb-tls-connect._tcp` *is* the statement that the device speaks the TLS transport. "May", not "does": the service type says nothing about whether this server has already paired, and an already-paired device advertises exactly the same thing. |
| `src/app/client/NetworkDiscoveryPanel.ts` | The "Pair a new device" QR / pairing-code UI, in the **Available Network Devices** panel on Home, beside **scan network** and **manually add** — not a modal. |

**Wire shapes**, because the guide named these routes without them and the `qr` response already changed once:

| Route | Request | Response |
|---|---|---|
| `POST /api/devices/pair/qr` | — | `{ sessionId, svg, expiresInMs }` |
| `POST /api/devices/pair/code` | `{ address, code }` | `{ sessionId }` |
| `GET /api/devices/pair/status?sessionId=` | — | `PairingStatus`; **404** for an id the service has no account of. A session **displaced by a newer one** still answers 200 — see below. |
| `POST /api/devices/pair/cancel` | `{ sessionId }` | `{ ok: true }` |

Two of those are easy to get wrong. **`expiresInMs` is a duration, deliberately not an `expiresAt` deadline** — the browser cannot read the server's clock, so an absolute deadline forced it to difference two unrelated clocks and any skew surfaced as a wrong "stops working in about N", or as no note at all. The client converts it against its own clock the instant it arrives. And **`status` answering 404 is the normal end of a canceled session**, not an error: canceling drops the session server-side, so a client that cancels and then polls gets a 404 and must read it as success. An unknown id must not be a way to read somebody else's session.

**A session the user REPLACED is not the same case as one they canceled, and no longer 404s.** Starting a second session drops the first without canceling it — the implicit-cancel seam. That used to leave the first session's client polling an id the service had forgotten, so it got a 404 and rendered it as "That pairing session is no longer available.": a sentence about a failed lookup, in the one situation where the server knows exactly what happened. `PairingService` now keeps the displaced session's terminal status in a **single slot** (`superseded`) and answers it, so that client is told it was replaced and where to continue. One slot rather than a map, because only the displaced session has a client still polling — an unbounded map keyed by request would be a memory leak. It holds a `PairingStatus`, never the session, so the pairing password cannot survive in it by construction. Cancel is unchanged and still 404s; both behaviors are pinned by tests so a later change cannot quietly collapse them into one answer.

### 14.3 Dependencies

The dependency updater panel (section 13) now lives in **Settings → Dependencies** (section 27), not on the home page. It shows installed vs. latest versions for Node.js + node-pty, ADB, scrcpy-server and mkcert with update controls. In a container the tab is replaced by a note, and neither Node.js nor mkcert is in the set at all (§13.1, §26.5). See section 13 for full details.

What is left is `DependencyAlertCard` — an alert, not a list. It stays hidden until something actually needs updating, says only which dependency that is, and its button opens the Settings dialog **on the Dependencies tab**. It lives in the **top bar**, in the same fixed cluster as the theme toggle, the settings gear and the app-update pill, and is deliberately shaped unlike that pill — a 36 px icon circle in `--warning-color` against a text badge — so the two kinds of update are told apart without opening either. It was a `home-section` card appended after the device list until 2026-09-18, which put it at the bottom of the page while app updates announced themselves at the top, so a user watching the top bar never learned a dependency needed updating at all. The name of the dependency is carried in a visually-hidden span plus `title`/`aria-label`, because an icon-only control would otherwise throw away the one detail the alert exists to give. Its wrapper deliberately sets **no `display`** — a class rule outranks the UA stylesheet's `[hidden] { display: none }`, and a `display: flex` there silently defeated the `hidden` attribute the card hides itself with. It polls `/api/dependencies` every 15 s, and mounts inert (no fetch, no interval) unless all three of its predicates hold: the caller's role may see the section, the admin API will answer this caller at all — polling regardless 403-spams a healthy app — and this is **not** a container, where the image owns the dependency set and the tab the card's button opens is itself replaced by a note (§26.5). All three are the card's own, read off one `/api/config` runtime envelope, so there is exactly one copy of the decision. Any non-OK response or error **hides** the card rather than replacing it with an error box.

---

## 15. Logging

All server-side logging goes through `src/server/Logger.ts`, a lightweight utility that tees output to both the console and a persistent log file.

### 15.1 Usage

```typescript
import { Logger } from './Logger';
const log = Logger.for('MyModule');

log.info('Server started on port', port);   // stdout + file
log.error('Connection failed:', err.message); // stderr + file
```

`Logger.for(tag)` returns a tagged logger instance. The tag is automatically wrapped in brackets for consistent formatting.

### 15.2 Log Files

Production installs (MSI/AppImage) write all logs to `<dataRoot>/logs/` (Windows: `C:\ProgramData\WsScrcpyWeb\logs\`). All log files use ISO 8601 timestamps.

| File | Source | Content |
|------|--------|---------|
| `ws-scrcpy-web.log` | Node `Logger` utility | **Canonical Node-server log** — application-level logging (this section's subject) |
| `launcher.log` | Rust `common::log` | **Canonical launcher log** — supervisor lifecycle, control markers, elevated runner, operation-server |
| `tray.log` | Rust `common::log` (tray helper) | **Canonical tray log** — tray lifecycle, per-session mutex, balloon notifications |
| `server.log` | Rust launcher (Node child stdout/stderr redirect) | **Thin crash-catcher** — `Logger` suppresses its own echo under the launcher (`isTTY` gate); only fills on raw crashes / native failures |
| `service.log` | Service manager (launcher stderr capture) | **Thin crash-catcher** (service mode only) — launcher suppresses normal lines under a service (`is_terminal()` gate); only fills on raw launcher panics |
| `post-stop.log` | `post-stop.bat` (generated by elevated runner) | Service uninstall and update-apply post-stop actions |

**`ws-scrcpy-web.log` specifics:**

| Property | Value |
|----------|-------|
| **Location** | `<dataRoot>/logs/ws-scrcpy-web.log` (installed) or project root (dev mode) |
| **Format** | `{ISO 8601 timestamp} [{tag}] {message}` for info, `{ISO 8601 timestamp} [{tag}] ERROR {message}` for errors |
| **Writes** | Synchronous (`fs.appendFileSync`) so crash output is never lost in a buffer |
| **Rotation** | Per write, if the log file reaches 10 MB it is renamed to `ws-scrcpy-web.log.1` (one backup kept) |

Example output:

```
2026-04-16T05:53:28.179Z [Server] Listening on:
	http://htpc:8000/ http://localhost:8000/
2026-04-16T05:53:28.181Z [Server] 	http://192.168.86.3:8000/ http://127.0.0.1:8000/
2026-04-16T06:01:12.445Z [ScrcpyConnection] Starting session for 192.168.86.43:5555 (scid=1a2b3c4d)
2026-04-16T06:01:14.102Z [ScrcpyConnection] Session ready: Google TV Streamer 1920x1080
```

### 15.3 Modules Using Logger

All 12 server-side files use the Logger. No raw `console.log` or `console.error` calls exist outside of `Logger.ts` itself.

| Module | Tag | Typical messages |
|--------|-----|-----------------|
| `index.ts` | `Server` | Startup, shutdown, signal handling |
| `ScrcpyConnection.ts` | `ScrcpyConnection` | Session lifecycle (start, ready, release, exit) |
| `DeviceProbe.ts` | `DeviceProbe` | Encoder/display probing |
| `Utils.ts` | `Server` | Network interface listing |
| `WebSocketServer.ts` | `WebSocket Server {tcp:PORT}` | WS server stop |
| `connectionGuard.ts` | `Connection` | A connection closed for an unreadable message |
| `WebsocketMultiplexer.ts` | `WebsocketMultiplexer` | Service init failures |
| `ControlCenter.ts` | `ControlCenter` | Device list errors, init failures |
| `Device.ts` | Per-device tag | Max update attempts reached |
| `DeviceTracker.ts` | `DeviceTracker` | Commands that fail |
| `RemoteShell.ts` | `RemoteShell` | A shell that cannot start, an ignored second `start`, a failed terminal, write, resize or kill |
| `FileListing.ts` | `FileListing` | Invalid messages, wrong commands |
| `FilePushReader.ts` | `FilePushReader` | Push errors |

### 15.4 Adding Logging to New Code

When adding a new server-side module:

1. Import the Logger: `import { Logger } from './Logger';` (adjust relative path)
2. Create a module-level logger: `const log = Logger.for('ModuleName');`
3. Use `log.info()` for normal flow and `log.error()` for failures
4. For classes with instance-specific tags (like `Device.ts`), call `Logger.for(this.TAG)` where needed

### 15.5 Crash Handlers

`src/server/index.ts` registers `uncaughtException` and `unhandledRejection` handlers that log to file before the process exits. These catch errors that bypass the Logger (e.g., unguarded `ws.send()` on a closed socket). Look for `Uncaught exception:` or `Unhandled rejection:` in the log file.

---

## 16. Device Labels

User-assigned names for devices that persist across sessions, disconnects, and restarts.

### 16.1 Data Storage

Labels are stored **per-user** in the `device_labels` table of the app's SQLite store (`<dataRoot>/wsscrcpy.db`), keyed `(user, serial)` where the serial key is a hardware serial (`ro.serialno`), a MAC address, or the adb transport of a device with no serial of its own (below). On a successful network connect, the label is written under BOTH keys when available — serial via `adb -s <addr> shell getprop ro.serialno`, MAC via `MacResolver` from the system ARP cache — so one user's rows may mix key types:

| user_id | serial | label |
|---|---|---|
| 1 | `49241HFAG07SUG` | Living Room TV |
| 1 | `47121FDAQ000WC` | Jamie's Pixel 9 |
| 1 | `aa:bb:cc:dd:ee:ff` | Living Room TV |

The real serial is the one source of truth for a device's name: the device card reads `labels[ro.serialno]`, and a rename or clear on the card (PUT `/api/devices/labels`) is made by serial. The MAC copy follows it: every successful connect on a host that knows the device's serial records the MAC against it (`DeviceStore.recordMac`, the `devices.mac` column, schema v3), and the PUT renames or deletes the label under that recorded MAC along with the serial's. Without that link a cleared name came back on the next rescan that reached the device by MAC alone. A MAC copy written before v3 has no link at first; the device tracker supplies it without a reconnect: when it reads the properties of a TCP transport on a host and the serial has no MAC recorded, `Device.backfillMac` resolves the transport's host through `MacResolver` and records it (best-effort, never failing the read). A copy under a MAC never recorded against a serial is still not reached. The scanner's hit lookup (`resolveHitIdentity` in `src/server/network/scanIdentity.ts`) still reads the real serial first:

1. an explicit label;
2. the hit's own serial, when it is not an address (an mDNS hit: what the device advertises; one with no serial advertises `unidentified`, or a random id over TLS, which no name is kept under);
3. the serial of the device last recorded at the hit's address (`DeviceStore.findByAddress`), or its transport when it has no serial of its own. This is how a TCP hit, whose serial is only its probe address, reaches the device's current name;
4. the MAC alias (off a container only), unless step 3 found a device keyed by its transport;
5. a label filed under the probe address itself, unless the device recorded there has a serial of its own. It is the name of a device without one, or an old row of the connect route before row 19.5.

A serial many devices share (`isUniqueSerial`) is no serial in any of these steps.

Step 3 depends on the address join: every successful `POST /api/devices/connect`, named or not, runs `getprop ro.serialno` (for an mDNS hit the device tracker's read answers instead) and calls `claimAddress(serial, address)` with the address in the form a scan hit carries (`scanAddressFor`: a bare host gets `:5555`, a hostname is resolved to its IPv4). `claimAddress` clears the address from any other device's row, since one address belongs to one device at a time. In a container, where there is no MAC, step 3 is the only way a rescan finds a name.

**One device, one `devices` row, keyed by `ro.serialno` (M11).** The device tracker records what it reads (manufacturer, model, last seen) under the device's real serial, never under the adb transport id (`recordTrackerSighting` in `src/server/api/deviceObserved.ts`, called from `Device.fetchDeviceInfo`). Before M11 it wrote under the transport, so a Wi-Fi device had a `<ip>:5555` row holding the model beside the serial row connect wrote with the address and MAC, and step 3 joined to the row with no model, so a rescan never showed the remembered model. Now, when the transport id differs from the serial, `DeviceStore.mergeDeviceInto(transport, serial)` folds the transport row into the serial row and deletes it: the serial row's values win where set, the transport row only fills gaps (an address or MAC is never nulled), and the newer `last_seen_at` wins. A sighting with no serial yet writes nothing, and neither does one whose serial many devices share (M11 fix 1): `isUniqueSerial` in `src/common/deviceSerial.ts` holds the one list (empty, `unknown`, `unidentified`, `0123456789ABCDEF`, and the Android emulator's `EMULATOR<version>` serial, e.g. `EMULATOR37X1X11X0`), and such a device stays keyed by its transport as before its serial is read. For a TCP transport (`host:port`) the tracker also claims the address against the serial, as connect does, through `scanAddressFor`: a hostname is recorded at its IPv4, an IPv4 or bracketed IPv6 literal as it is; a USB transport claims no address, and a claim whose transport went away during the DNS lookup, or now answers with another device's serial, is dropped (`Device.claimTransportAddress`). When a transport stops being a `device` (offline, unauthorized, gone) the serial read on it is forgotten, on the descriptor and in `serialReadOn`, since whatever answers there next may be another device (DHCP reuse, a swapped cable). There is no migration and no startup sweep: an old transport row goes the next time the tracker sees that device on that transport.

**Stream settings follow the device too (M11).** `device_settings` (per user, per device, per scope: `video`, `audio`) is keyed by `ro.serialno`, so one device keeps one set across USB, Wi-Fi and an IP change. The column is still named `udid` (no schema change). In the browser, the device list binds each descriptor's transport `udid` to its `ro.serialno` (`settingsService.bindSerial`, from `DeviceTracker.buildDeviceRow`), and every `SettingsService` device accessor (`hydrateDevice`, `getDeviceVideo`/`getDeviceAudio`, `setDeviceVideo`/`setDeviceAudio`, `getDevice`/`patchDevice`) maps its udid to that serial, so `BasePlayer`, `AudioSettingsStore`, `ConfigureScrcpy`, `StreamClientScrcpy` and the connect button all read and write the serial's set; an empty or placeholder serial drops the binding (`bindDeviceSettings` in `src/app/googDevice/client/deviceSettingsBinding.ts`). The serial can arrive while the browser is still fetching the settings under the transport. `hydrateDevice` therefore resolves only once the key the udid has at that moment is hydrated: it asks for the new key on its own (at most `HYDRATE_ATTEMPTS`, 5, keys in one call) and never copies the old key's answer over, since an address can pass to another device; what was read under an address is forgotten whenever its binding changes. A write made before the answer wins over it and keeps the saved video fields it does not carry, and a fetch waits for earlier writes made through the same udid. `ConfigureScrcpy` compares `bindingOf(udid)` before it shows saved values after its probe, and on **load**, and hydrates again when the binding moved. A write made under an address with no serial bound makes the page read the serial's set again once one is bound, on every connection to that device. The SDK level can be missing in the same first moments. `knownSdk()` (`src/common/AudioDefaults.ts`) keeps "unknown" apart from "too old": `ConfigureScrcpy` takes the level from its probe, else from the tracker's current descriptor, and rules nothing out while neither has it; the connect button asks for audio, because `ScrcpyConnection.start` reads the level itself and turns audio off below SDK 30. **save** stores a saved audio value the user did not change as it was, even where the form shows another one because the device cannot use it. When the settings cannot be read at all, the dialog shows the reason with **save** and **connect** disabled (**load** tries again, and probes the device whenever no probe has finished yet, one at a time), and the connect button opens the stream window with `stream failed: <reason>`. On the server, `GET`/`PATCH /api/settings/device?udid=` resolves a transport the tracker has read a serial on (`serialReadOn`) to that serial, so a stream opened from a direct link, which knows only the transport, reaches the same set. A key that is a transport the tracker holds (`ControlCenter.getDevice`) but whose properties it has not read yet is never used as it is (M11 fix 1): the request waits up to `SERIAL_WAIT_MS` (3 s) for the read (`Device.whenSighted`), then uses the serial, or the transport itself when the device reported no serial that names one device; if the read does not land in time, or the transport is not a `device`, it answers `503` with `Retry-After: 1` and stores nothing. Without that, a Configure opened, or a deep-link stream tab's write made, just after a device turned `device` or the server restarted landed under the transport, and once the serial had a set of its own the adoption below never moved it, so the change was lost without an error. The client retries a `503` up to `DEVICE_SETTINGS_ATTEMPTS` (4) times, following `Retry-After`, logs each retry, and then rejects with what it means (`SettingsService`); `setDeviceVideo`/`setDeviceAudio` log that rejection. Any other key (the device list's serial, an e2e fake device) is used as it is, at once. Settings written under a transport before M11 are adopted when the tracker sees the device on that transport (`DeviceStore.adoptTransportSettings`): per user, a user with no settings under the serial yet takes that transport's whole set, which moves to the serial; a user who already has a set under the serial keeps it and the transport rows stay in place, so nothing is lost silently. Because an address is reused, a transport's set is adopted only when the transport's own `devices` row, as `mergeDeviceInto` found it, recorded the model the tracker sees now or no model; a transport with no row, or a row naming another model, keeps its set where it is. Labels are not migrated: a name filed under `<ip>:5555` before row 19.5 is still read by step 5.

**A name typed before the serial is readable.** Right after `adb connect` a device can still be unauthorized, or slow, so `getprop ro.serialno` throws or answers empty, and the connect still answers 200 without waiting. The typed name is then held in memory (`src/server/api/pendingLabels.ts`), keyed by the adb transport (the connect address, with `:5555` added to a bare host) and by user, together with the scan address and the MAC resolved at connect. It is filed under the serial, and the address and MAC are recorded against it, the first time that serial is known: when the device tracker reads the transport's properties (`Device.fetchDeviceInfo`, before the update that makes the card refetch labels), or on the next connect to that address whose lookup succeeds. A name typed on that later connect wins over the held one. The first real answer from the address decides whose the held name is: it replaces a name that device had when it was typed, but not one the user has given it since, on its card or at another address, and a device that answers there later does not get it. The tracker polls on its own clock, so it can read the properties while the route is still awaiting `getprop`, the MAC and DNS; the route therefore asks for a serial already read on the transport (`serialReadOn`) after its last await and, when there is one, files the name at once instead of holding it. A serial read on a transport is forgotten with it, under the same disconnect rules as a held name. The held name is dropped when it is applied, when the transport disconnects (`POST /api/devices/disconnect`, or the tracker seeing the transport gone), and after `PENDING_LABEL_TTL_MS` (10 minutes); an expired one names nobody but the device its scan hit advertised, so it cannot name a different device that later answers at the same address. A restart drops it too. A name is filed under the address itself only for a device that has no serial of its own (next paragraph). A bounded `getprop` retry was not used: an unauthorized device waits on a person accepting the prompt, which no short retry covers, and the tracker already re-reads properties once the device turns `device`. See 14.2.3 for the write site in `DeviceDiscoveryApi.connect()`. In today's open mode every request resolves to the implicit admin (`user_id = 1`) via `resolveUserId(req)`; once auth lands, each user gets their own labels.

**A device with no serial of its own is named by its adb transport (#1003).** A device may report no `ro.serialno` (a redroid container) or one many devices share (`isUniqueSerial`). `deviceKey(serial, udid)` in `src/common/deviceSerial.ts` is the card's rule, and the connect route and scan hits follow the same one: the serial when it names one device, else the transport (`10.0.0.5:5555`), as for stream settings.
- *Typed on the card.* The PUT resolves the key as the settings route does (`deviceKeyFor`), so a name typed before the serial is read lands under the serial, and one the server cannot key yet is refused with a 503, which the card shows as not saved. A serial that has a `devices` row needs no read, so a USB phone can be renamed through the route while it is offline. A card shows a name kept under its transport only once the device there has been read (`properties.read` on the descriptor): until then it could be another device's.
- *Typed at connect.* The held name is filed under the transport once the tracker has read the device and found no serial of its own (`Device.keyByTransport`, `filePendingUnderTransport`), and the MAC copy the connect wrote is removed, since containers behind one host share a MAC. That answer settles whose the name is: the held entry is dropped, and a device with a serial that takes the address over, even within ten minutes and without adb dropping the transport, does not get the name. If the properties came back empty (no model), the serial may only be late: the entry stays, and a serial read on that transport before it expires takes the name, a rename on the card included, and the address gets back the name it had before. In that one case a different device that took the address over would get it, since nothing tells the two apart.
- *Connected from an mDNS hit.* The advertised serial is only a hint. The typed name shows under it from before the connect, as it always did, so it survives a connect that fails and a server restart; it is also held (`holdName`), and only the device's own answer confirms it. Every other way the held entry can end gives the advertised serial back the name the user had for it: the device reports another serial or none, a newer connect to the address replaces the entry, the transport disconnects, or the entry has expired when a later connect sweeps it. The sweep leaves one expired entry alone: that of a failed connect, when the same user connects a hit that advertises the same serial again with no new name, since the scan has just offered them that name. All of them go through one function (`leave` in `pendingLabels.ts`), which also takes back the copy of the name under the MAC. The tracker's poll can notice the end of an earlier connection to the address only after the new connect has returned: a transport missing from a list adb was asked for before that does not end the wait (`forgetPendingLabels`). An entry that ends while the connect is still looking up the MAC and the address does not come back. What the serial had before is remembered per user and serial, from the first of several connects. If the user names one serial at two addresses, an answer that confirms it settles that name and those typed before it (`confirmName`); a name typed later keeps showing and waits for its own address, and if that is another device, the confirmed name comes back. A name the user gives or clears in the meantime (`fileName`) is final and is never taken back, with one exception: a name cleared under the address after an empty answer. If a serial is then read there, the clear does not move to it, so an older name saved for that serial shows, and the address gets back the name it had before. After a connect that failed, the name is not given to another device that answers there, and it is the advertised device's for good once that serial is read on any connection, or already was when the connect failed (`confirmFailed`). A device disconnected and connected again from its hit between two polls of the tracker is not read again, so the tracker's last read confirms the hit when both name the same serial. The memory of what was there before does not survive a restart: a name shown under an advertised serial then stays, also if the device was another one. The advertised serial is never noted as the serial read on the transport, so no settings are keyed by it.
- *Rescan.* When the tracker reads such a device, its address is taken from whichever device had it before (`Device.claimOwnTransport`), and once it is named the transport is recorded in `devices` at that address with its model, so the hit offers the name the card has. One that nobody named writes no row. The row's key is `transport:<udid>` (`transportRowKey`), not the bare transport: only a bare one, left from before M11, lets the next device with a serial adopt the stream settings kept there (`adoptTransportSettings`), so the settings of a device without a serial stay with its address.
- *When the address changes* the device shows as unnamed, and its name stays with the old address: another device without a serial that DHCP or Docker later gives that address shows it. Stream settings of such devices behave the same way. A device that is given a serial (a container restarted with one) is unnamed until it is named again.
- *Names saved under a placeholder serial* before this are not migrated, since nothing says which device they were meant for. They stay in the table unread (a USB device whose transport is that placeholder still uses its own) until the user's settings are reset.

**`DeviceStore`** (`src/server/db/DeviceStore.ts`), reached via `Config.getInstance().db.devices`:
- `getLabel(userId, serial)` / `setLabel(userId, serial, label)` / `deleteLabel(userId, serial)` / `getAllLabels(userId)` — per-user upserts into `device_labels`; the dual-key serial/MAC semantics live in the caller.
- Also owns the shared `devices` observed-metadata table (manufacturer/model/address/last-seen, upserted from scans + connected-device props, keyed by `ro.serialno`). `mergeDeviceInto(transport, serial)` folds a pre-M11 transport-keyed row into the serial row. `claimAddress(serial, address, at)` records where a device answered on connect or was seen by the tracker, and `findByAddress(address)` reads it back for the scanner. `recordMac(serial, mac)` / `getMac(serial)` hold the MAC a device was last seen with, which the label PUT uses to keep the MAC copy in step; like an address, a MAC belongs to one device row at a time.
- `getDeviceSetting` / `setDeviceSetting` / `getDeviceSettings` read and write `device_settings` by the device's serial; `adoptTransportSettings(transport, serial, transportRow, sightedModel)` adopts a pre-M11 transport-keyed set (rules above), and `mergeDeviceInto` returns the `transportRow` it folded.
- The old single-file `DeviceLabelStore` was removed in favor of the per-user `device_labels` table. (The one-time `device-labels.json` → `device_labels` import that bridged pre-store installs was dropped in beta.69 — pre-1.0, there are no production installs to migrate.)

### 16.2 Device Identification

**Hardware serial** (`ro.serialno`) is the stable identifier. It never changes across reboots, IP changes, or reconnects.

**Connected devices:** `ro.serialno` is fetched via `getprop` as part of the normal property polling cycle. Added to the `Properties` array in `src/server/goog-device/Properties.ts` and the `GoogDeviceDescriptor` type. Flows to the browser automatically via the WebSocket device update pipeline. It is cleared on the descriptor whenever the transport stops being a `device`, and read again when it is one (§16.1). A serial many devices share (`isUniqueSerial`, §16.1) identifies nothing: `dedupeByHardwareSerial` does not merge two transports on it, and the settings binding ignores it.

**Scan results (mDNS):** Serial is parsed from the mDNS service name using `parseSerialFromMdnsName()` in `src/server/AdbClient.ts`:
- `adb-49241HFAG07SUG` (plain `_adb._tcp`) -> `49241HFAG07SUG`
- `adb-47121FDAQ000WC-7vmR8a` (`_adb-tls-connect._tcp`) -> `47121FDAQ000WC` (TLS instance suffix stripped)

**Scan results (TCP port-5555 sweep):** The single-socket CNXN probe in `AdbHandshakeProbe` identifies liveness but does not expose the real serial. On a TCP hit the scanner emits `scan.hit` with `serial = address` (the ip:port used as a placeholder identifier), and MAC is resolved via `MacResolver` from the system ARP cache. Real `ro.serialno` is only fetched when the user clicks **Connect** on the card: `DeviceDiscoveryApi.connect()` treats the posted address-form serial as unknown, runs `adb connect <address>` then `adb -s <address> shell getprop ro.serialno`, writes the label under the real serial and the MAC per the dual-key scheme in 14.2.3, and records the address against the real serial. Before row 19.5 the address-form serial skipped that lookup, so the name was filed under `<ip>:5555` and the card showed "Unnamed Device". For render-time label display a later TCP hit is resolved through that recorded address to the real serial (§16.1, step 3), with the MAC as the fallback.

### 16.3 Connected Device Cards

Each device card has a "Device Name:" row as the first table row:

| Device Name: | Living Room TV &emsp;&emsp; [pencil icon] |
|---|---|
| Model: | Google TV Streamer |

- **Labeled devices:** Name shown in bold (15px, weight 600)
- **Unlabeled devices:** "Unnamed Device" shown in italic, dimmed (opacity 0.5)
- **Pencil icon:** Always visible, right-aligned in the cell. Clicking it enters edit mode.
- **Edit mode:** Text input replaces the label span, pencil becomes a checkmark. Enter or checkmark saves (PUT `/api/devices/labels`). Escape cancels. The label lookup uses `deviceKey`: `ro.serialno` from the device descriptor, or the `udid` when that names no single device (§16.1). While a save is out the editor takes no second one, and escape still closes it: the late answer then changes nothing on the card, and a name that was saved shows at the next refresh. A refused save or a network error leaves it open with the typed text and "name not saved, try again" under it. If the device list rebuilds that card meanwhile, the editor closes and the saved name shows.

Built via DOM manipulation in `DeviceTracker.buildLabelCell()` because the `html` template tag XSS-escapes values and cannot host interactive elements.

### 16.4 Network Scan Cards

Each scan result card includes an optional "Name this device..." text input. If a name is entered before clicking Connect, it is sent with the connect request and saved server-side. If the device was previously named, the input is pre-filled. The offered name may be that of a device that had the address before, so it is sent only if the user changed it; clearing it sends nothing, and the saved name stays. Once a card has sent a typed name and the connect failed, what the box says goes along with every further try, also when it is empty, which withdraws the earlier name (`withdrawName`). A new scan rebuilds the cards and drops what was typed. A name known only under the MAC, or under a host name while the hit is an IP address, is offered but not saved until it is edited.

If the store refuses the typed name, the device is connected all the same: the connect route logs the reason and adds `nameSaved: false` to its success answer, and the scan card or the manual form stays open with the typed text and "connected, but the name could not be saved". A name that has to wait for its device is filed only after that answer, so the route tries the write at once (`tryName`); a store that starts failing between the two shows in the log only.

### 16.5 Components

| File | Purpose |
|------|---------|
| `src/server/db/DeviceStore.ts` | Per-user label persistence (`device_labels` table in `wsscrcpy.db`) |
| `src/server/AdbClient.ts` | `parseSerialFromMdnsName()` helper |
| `src/server/api/DeviceDiscoveryApi.ts` | REST endpoints for labels |
| `src/app/googDevice/client/DeviceTracker.ts` | `buildLabelCell()` -- inline edit UI |
| `src/app/client/NetworkDiscoveryPanel.ts` | Optional name input on scan cards |
| `src/style/devicelist.css` | Label row, pencil icon, edit input styles |
| `src/style/home.css` | Discovery card actions layout |

---

## 17. Sleep/Wake Toggle

Device cards show a sleep/wake button that reflects the current screen state and lets users turn devices on or off.

### 17.1 Architecture

Screen state is polled **server-side** and pushed to browsers via the existing WebSocket device update channel. This ensures the cost scales with device count only, not with the number of open browser tabs.

```
ControlCenter.pollDevices() [every 5s]
  └─ for each connected device (concurrent):
       Device.checkScreenState()
         └─ adb shell "dumpsys power 2>/dev/null | grep mWakefulness"
         └─ if state changed → update descriptor → emit('update') → WebSocket push

Browser (DeviceTracker)
  └─ receives descriptor with screen.state field
  └─ buildDeviceRow() renders button based on descriptor['screen.state']
```

The browser **never polls**. State flows passively via WebSocket, so an unfocused tab costs nothing.

### 17.2 State Detection

**ADB command:** `dumpsys power 2>/dev/null | grep mWakefulness`

The `2>/dev/null` suppresses "Broken pipe" stderr noise that occurs when grep exits before dumpsys finishes writing.

**State mapping:**
| `mWakefulness` value | `screen.state` | Button label | Button color |
|----------------------|-----------------|-------------|--------------|
| `Awake` | `awake` | "turn off" | Red (#f06c75) |
| `Asleep` | `asleep` | "turn on" | Green (#4ade80) |
| `Dozing` | `asleep` | "turn on" | Green (#4ade80) |
| (unknown/error) | `unknown` | "checking..." | Gray, disabled |

Dozing is the screensaver/ambient mode -- functionally asleep from the user's perspective.

### 17.3 Toggle Mechanism

Clicking the button calls `POST /api/devices/sleep-wake` with `{ udid, action: "sleep"|"wake" }`.

| Action | ADB keyevent | Android constant |
|--------|-------------|-----------------|
| sleep | `input keyevent 223` | KEYCODE_SLEEP |
| wake | `input keyevent 224` | KEYCODE_WAKEUP |

These are explicit sleep/wake events (not KEYCODE_POWER which is a toggle). The endpoint waits 500ms for the device to respond, then re-checks state and returns `{ awake: boolean }`. The button updates immediately from the API response; the server-side poll confirms and broadcasts the state on the next 5s cycle.

### 17.4 Performance

Benchmarks on Google TV Streamer 4K (hardwired Ethernet):
- `dumpsys power | grep mWakefulness`: ~240ms average (234-281ms over 5 runs)
- `dumpsys power` reads in-memory PowerManagerService state -- no disk I/O on the device
- At 5s intervals with concurrent `Promise.all`, even 500 devices adds ~240ms wall time per poll cycle

### 17.5 Descriptor Field

`GoogDeviceDescriptor['screen.state']` -- added as `'awake' | 'asleep' | 'unknown'`. Initialized to `'unknown'` when a device first connects. The first poll cycle (within 5s) resolves it to a real state.

### 17.6 Components

| File | Purpose |
|------|---------|
| `src/types/GoogDeviceDescriptor.d.ts` | `screen.state` field definition |
| `src/server/goog-device/Device.ts` | `checkScreenState()` -- ADB query, change detection, emit |
| `src/server/goog-device/services/ControlCenter.ts` | Concurrent screen state polling in `pollDevices()` |
| `src/server/api/DeviceDiscoveryApi.ts` | `screen-state` GET and `sleep-wake` POST endpoints |
| `src/app/googDevice/client/DeviceTracker.ts` | Button rendering from descriptor state, click handler |
| `src/style/devicelist.css` | Button styles (`.sleep-wake-btn`, `.state-on`, `.state-off`, `.state-unknown`) |

## 18. node-pty Prebuilt Resolution

`node-pty` is a native Node module used by the shell modal to spawn an
interactive terminal. Historically it required a C++ toolchain at install
time; as of SP1+SP1b (April 2026) the app uses a two-source prebuilt chain
so no user ever compiles native code. `node-pty` is an `optionalDependency`;
the repo's `.npmrc` sets `ignore-scripts=true` globally so the package's
native `node-gyp rebuild` install hook is skipped. The binary arrives via
our own prebuilt matrix.

### 18.1 Runtime Resolution

At server startup, `src/server/NodePtyResolver.ts` executes a chain
and caches the result:

**The install image is never loaded from and never written to.** node-pty
is shipped as a *seed* at
`<installRoot>/current/seed/node-pty-pkg/node_modules/` and copied out to
the data root before anything loads it. Pre-v0.1.23 the resolver both read
from and copied back into `<installRoot>/current/node_modules/`, writing
runtime state into the install image, which surfaced as `EIO Access is
denied` on conpty in pre-beta.7 logs — beta.7's icacls grant made the
write *succeed*, which fixed the symptom and left the write. Approach C
removed it: runtime state lives under the data root, full stop.

0. **Seed version** — read the upstream version from the seed package's
   `package.json`. No seed → `{ available: false, reason: 'no-seed-package' }`;
   nothing else is attempted.

1. **Stage into the data root** — target is
   `<dataRoot>/dependencies/node-pty/v{version}-{platform}-{arch}[-{libc}]/`.
   If it has no `pty.node` yet (first launch, or a wiped data root), copy
   the whole seed package tree there. Failure →
   `{ available: false, reason: 'seed-stage-failed' }`.

2. **Load from the data root** — via `createRequire()` anchored on a marker
   path *inside* that directory, obtained through
   `process.getBuiltinModule('module')`. Both halves matter: the builtin
   lookup dodges webpack's static-import rewriting (webpack does not analyze
   `process.*` expressions), and anchoring the require inside the package
   dir means Node resolves `node-pty` against *that* tree rather than the
   install image's `node_modules`. If the seeded `pty.node` matches the
   running Node ABI, this succeeds and the chain ends here — no network.

3. **Download + overlay on ABI mismatch** — the normal case after a Node
   auto-update bumps the ABI. Fetch the matching prebuilt tarball, verify
   SHA256, extract into a staging dir with `--strip-components=1`, overlay
   it into the staged package's `build/Release/`, then retry step 2.
   Failures → `download-failed` or `load-failed-after-download`.

There is deliberately **no fallback to `node_modules/node-pty`** — not the
install image's, and not a dev checkout's. A `pty.node` that npm compiled
during `npm ci` is never consulted.

On any failure the resolver returns `{ available: false, reason }`,
`/api/capabilities` reports `{ shell: false }` with the reason, and the
shell anchor on every device card is disabled-via-CSS + `aria-disabled` +
tooltip (smoke row 9.5). Every other feature continues to work.

> **macOS has no shell modal yet, and the reason is worth understanding.**
> Because there is no `node_modules` fallback, the `pty.node` that node-gyp
> would happily build on a Mac during `npm ci` is never reachable — the only
> route is step 3, which needs a published darwin prebuilt *and* a resolver
> that asks for the right key. The matrix below now publishes `darwin-arm64`,
> so the first half is done. The second half is not: `getHostInfo()` still
> collapses `darwin` to `linux`, so the resolver asks for
> `…-linux-arm64-glibc` and finds nothing. Widening that is the macOS-support
> work in flight; until it lands, the tarballs exist but go unused.

### 18.2 Fallback Publisher Workflow

A GitHub Actions workflow at `.github/workflows/node-pty-prebuilds.yml`
runs weekly (Mondays 09:00 UTC) and on manual dispatch. A pre-check
compares tracked state in `.github/state/node-pty-prebuilds-state.json`
against the latest Node LTS list from `nodejs.org/dist/index.json` and
the latest `microsoft/node-pty` upstream release. On any change, a 12-row
matrix builds prebuilts for:

```
{win32 x64, win32 arm64, linux x64 glibc, linux arm64 glibc, linux x64 musl, darwin arm64}
× {current LTS, prior LTS}
```

Two gaps, both deliberate. Hosts in either land in the
`{ available: false, reason: 'no-prebuilt-for-abi-...' }` path and get the
shell-disabled UI; everything else keeps working.

- **`linux arm64 musl`** — GitHub Actions' JS-action runtime (checkout,
  setup-node, upload-artifact) cannot execute inside an Alpine container on
  an ARM64 runner. See `actions/runner#801`.
- **`darwin x64` (Intel Macs)** — GitHub's macOS runners are Apple silicon.
  Producing an Intel tarball would mean cross-compiling with
  `npm_config_arch=x64` and publishing a binary no runner can load, let
  alone test, which is a worse trade than the shell-disabled UI. **Closed as
  won't-fix on 2026-09-06** (user decision, todo item 70): Apple stopped
  selling Intel Macs in 2023, so this population only shrinks. An Intel Mac
  runs everything except the shell modal, which reports
  `{ available: false, reason: 'no-prebuilt-for-abi-…' }`; not a gap awaiting
  hardware.

**The Alpine legs pull a MAJOR Docker tag (`node:24-alpine`), never an exact
patch.** nodejs.org publishes a release the moment it is cut; the official
Docker images are built afterwards, so `node:<exact-patch>-alpine` 404s during
that window. On 2026-08-26 the pre-check resolved 24.20.0, Docker Hub had no
24.20.0 tag at all, the musl-current leg died on `docker pull` — and because
`publish` is gated on *every* build leg succeeding, one upstream image lag
blocked the release for all six platforms. The major tag is the honest key
regardless: artifact names encode the ABI (`node-abi137`), not the patch, and
every 24.x is ABI 137. It also self-follows when the LTS pair moves on, so the
next major needs no edit here.

**The glibc legs run on a pinned `ubuntu-24.04`, never `ubuntu-latest`, and a
glibc-floor step checks what they built.** A `pty.node` needs the glibc of the
runner that compiled it. `ubuntu-latest` moved to ubuntu-26.04 about
2026-10-20; the 2026-10-26 run was the first on it, linked `GLIBC_2.42`, and
replaced every asset on `node-pty-prebuilds-v1.1.0`. The Docker image's Debian
trixie has 2.41, so its shell reported `load-failed-after-download` (smoke 9.5),
as would any host on an older glibc that downloaded the prebuilt. The step reads
the newest `GLIBC_` symbol version with `objdump -T` and fails the leg when it is
above `GLIBC_FLOOR`, so a later runner move stops before `publish` replaces
anything. The floor is 2.34, what all four glibc legs needed when it was set, and
not ubuntu-24.04's own 2.39: a floor at the runner's glibc would also pass a
node-pty upgrade that starts using a 2.35-2.39 symbol, which RHEL 9 (2.34),
Ubuntu 22.04 (2.35) and Debian 12 (2.36) cannot load. A leg that goes red on it
is a decision to make, not a number to bump: raise the floor only when dropping
those distros is intended.

Note that the darwin rows publish artifacts the resolver cannot yet find:
`getHostInfo()` still collapses `darwin` to `linux`, so it looks for a
`-linux-arm64-glibc` key. Widening that is the macOS-support work tracked
separately — publishing the tarballs is the half that has to come first,
because there is nothing to find otherwise.

The workflow attaches the tarballs + `SHA256SUMS` + `manifest.json` to a
versioned GitHub Release and updates a `node-pty-prebuilds-latest`
release whose only asset is the manifest (used by the consumer resolver).
Any failed matrix row auto-opens an issue tagged `prebuild-failure` with
a link to the run.

### 18.3 Libc Detection

`src/server/libcDetect.ts` probes three signals to determine whether the
runtime uses glibc or musl:

- `process.report.header.glibcVersionRuntime` (Node 15.6+)
- `/etc/alpine-release` file existence
- `ldd --version` stderr output

This ensures minimal containers without one or two signals still get a
correct answer.

### 18.4 Capability Surface

`GET /api/capabilities` returns `{ shell: boolean }`. `DeviceTracker`
fetches this once on mount and renders the shell anchor on each device
card as disabled-via-CSS + `aria-disabled` + tooltip when
`shell === false`.

### 18.5 Files

| File | Purpose |
|------|---------|
| `src/server/NodePtyResolver.ts` | Resolution chain: seed → stage into dataRoot → load via anchored `createRequire` → download + overlay on ABI mismatch. Never reads or writes the install image. |
| `src/server/libcDetect.ts` | glibc vs musl detection via process.report, alpine-release, ldd |
| `src/server/api/CapabilitiesApi.ts` | `GET /api/capabilities` endpoint returning `{ shell: boolean }` |
| `src/app/googDevice/client/DeviceTracker.ts` | Fetch capabilities on mount, gate shell anchor client-side |
| `scripts/fetch-prebuilts.mjs` | Pure-JS CLI for pre-fetching prebuilts (air-gapped setups, CI pre-test) |
| `vitest.globalSetup.ts` | Runs fetch-prebuilts before any test to ensure node-pty binary is present |
| `.github/workflows/node-pty-prebuilds.yml` | Weekly/manual dispatch CI; 12-row matrix, SHA256 verification, release publish |
| `.github/state/node-pty-prebuilds-state.json` | Tracked build state (Node LTS versions, upstream release) |
| `scripts/compute-matrix-versions.mjs` | Pre-check script for workflow matrix computation |
| `.npmrc` | `ignore-scripts=true` — prevents node-pty's install script from firing node-gyp rebuild |

### 18.6 Reference Docs

- **SP1 design spec:** `docs/superpowers/specs/2026-04-21-sp1-node-pty-prebuilts-design.md`
- **SP1 implementation plan:** `docs/superpowers/plans/2026-04-21-sp1-node-pty-prebuilts.md`
- **SP1b design spec:** `docs/superpowers/specs/2026-04-21-sp1b-node-pty-direct-design.md`
- **SP1b implementation plan:** `docs/superpowers/plans/2026-04-21-sp1b-node-pty-direct.md`

---

## 19. Service Mode Architecture

Service mode lets ws-scrcpy-web run as a Windows service (via [Servy](https://github.com/nicedayzhu/servy)) or a Linux **systemd** unit, so the app starts at boot and survives logouts. Both platforms share the same browser UI and `/api/service/*` endpoints (sections 19.3–19.4) but use different OS mechanics:

- **Windows** (sections 19.1–19.2) uses an **operation-server pattern** — privileged work is deferred to a `post-stop.bat` Servy hook, so uninstall needs no UAC prompt and there is no port-sweep delay.
- **Linux** (section 19.5) drives **systemd** directly, with an out-of-cgroup `systemd-run` teardown helper so an uninstall can stop the very unit that triggered it. User and system scopes are both supported; system scope is hardened for SELinux and runs only its own, root-owned deps.

### 19.1 Windows Install Flow (Servy)

1. User clicks "Install as service" in the welcome modal or Settings.
2. Browser calls `POST /api/service/install`.
3. `ServiceApi` invokes the elevated runner (section 20.3), which triggers UAC once. Inside that single elevated run, `install_service` in `launcher/src/elevated_runner.rs`:
   1. writes `post-stop.bat` and runs `servy-cli install`. The install turns Servy's crash recovery on with `--recoveryAction RestartProcess --maxRestartAttempts 3 --enableHealth --heartbeatInterval 30 --maxFailedChecks 1` (`launcher/src/servy_recovery.rs`). Servy 8.2 recovers nothing without `--enableHealth`: a crashed child is logged as `Process exited with code N and recovery is disabled.` and the service stops, which is how 0.5.10 and earlier installed it (qa-harness row 4.8). With it, Servy restarts the launcher 25 s after a non-zero exit (heartbeat minus 5 s), and the launcher starts Node. An exit 0 still stops the service, so an update's apply exit and **stop server & exit** are unchanged. Servy stores the setting when the service is registered, and an update never re-registers it, so the service-mode launcher repairs an older service each time it starts, on a background thread: it runs `servy-cli export --config json` into `%ProgramData%\Servy\` (admin-only, since the file is imported back as SYSTEM), sets `EnableHealthMonitoring`, `HeartbeatInterval`, `MaxFailedChecks` and `RecoveryAction`, `servy-cli import`s it back (no `--install`, so only Servy's database changes) and deletes the file. The running service host read its options before that, so once the server answers on its port, and still answers 30 s later (the startup dependency check runs after the listener is up, and Servy's stop is a hard kill), the launcher restarts the service ONCE, through a detached SYSTEM scheduled task (`WsScrcpyWebServyRecovery`, running `<dataRoot>\control\servy-recovery-restart.bat`, which logs to `logs\servy-recovery.log`), because stopping the service kills the launcher and everything it starts. The bat skips the restart while `control\apply-update-pending` or `control\uninstall-pending` exists, and runs `sc start` after it in case servy-cli's start half failed. The first start that finds recovery on writes `control\servy-recovery-checked`, and later starts skip the check, so a service installed by 0.5.11 or later pays for one export, at its first start. `launcher.log` reads `servy-recovery: crash recovery was off; turned it on` then `restarting the service once`, and after the restart `servy-recovery: crash recovery is on`. The marker `<dataRoot>\control\servy-recovery-restarted` keeps a repair that does not stick from restarting the service on every start. The repair is not in the `--veloapp-updated` hook: Velopack kills that hook after 15 s and then every process under the install root, and the post-stop bat starts the service 12 s after the stop, so a slow first `servy-cli` run there would take the new launcher down with it;
   2. **warms the service host.** It runs `%ProgramData%\Servy\Servy.Service.CLI.exe` once outside SCM, with `DOTNET_BUNDLE_EXTRACT_BASE_DIR` set to LocalSystem's temp base (`%SystemRoot%\SystemTemp\.net`, or `%SystemRoot%\Temp\.net` where `SystemTemp` doesn't exist), capped at 90 s;
   3. runs `servy-cli start`, retrying once 10 s later if it fails.

   Each step's duration goes to the launcher log. The warm-up exists because of SCM's 30 s start timeout. The host is a single-file .NET app, and on its first run Defender makes a serial cloud lookup (event 2010, ~1.4–3 s each) for every DLL it unpacks and loads. Measured on fresh Windows 11 guests (2026-09-24), a cold start timed out at 30.5 s, a warmed one took 0.8 s, and a warm restart took 0.6 s. The Node side waits up to 8 minutes for the whole elevated run, UAC prompt included (`ELEVATION_TIMEOUT_MS`), then `verifyServiceActive` polls for RUNNING and rolls the install back if the service never came up.
4. `ServiceOperationModal` opens in the browser, showing "installing service" and "please wait while the service is installed. the first install on a machine can take a couple of minutes." It opens before the POST, so it stays up for the whole elevated run.
5. The modal polls `GET /api/service/status` until it detects that the service-mode Node has started and written a new `webPort` to `config.json`.
6. On detection, the modal auto-navigates to the service-mode URL.

### 19.2 Windows Uninstall Flow (Operation-Server Pattern)

The uninstall flow avoids UAC by deferring privileged work to a `post-stop.bat` script that Servy runs after the service Node exits:

1. User clicks "Uninstall service" in Settings.
2. Browser calls `POST /api/service/uninstall`.
3. The service-mode Node writes an `uninstall-pending` marker file and spawns the Rust **operation-server** binary on the same port.
4. The service-mode Node exits. Servy's post-stop hook runs `post-stop.bat`, which detects the `uninstall-pending` marker and runs `servy-cli uninstall` (no UAC needed because the service process context has sufficient privileges).
5. `post-stop.bat` spawns a fresh user-session launcher (`ws-scrcpy-web-launcher.exe --local-takeover`).
6. The operation-server serves a static "please wait" transition page to the browser while the fresh launcher boots.
7. The fresh launcher writes its `webPort` to `config.json` and drops a stop marker. The operation-server detects the stop marker (or the fresh Node's readiness via `/api/discover`) and winds down.
8. The browser's `ServiceOperationModal` detects the `config.json` mtime change, reads the new `webPort`, and navigates to the local-mode URL.

### 19.2b Windows App Uninstall (whole-app removal) — distinct from 19.2

**Do not confuse this with 19.2.** That section removes the *service* and deliberately avoids UAC by
deferring privileged work to Servy's `post-stop.bat`. This one removes *the whole application*, and it
**does** raise a UAC prompt.

Entry point is `POST /api/service/uninstall-app` (Settings → Server → Uninstall…), which spawns the Rust
helper with `--windows-app-uninstall` and sacrifices the local instance so the helper can remove the
running install from outside it.

1. **Phase 1** stages a copy of the launcher in temp (`ws-scrcpy-web-uninstall-<pid>.exe`) so the
   original's image lock can release, then spawns that copy and exits.
2. **Phase 2** (the copy) waits for phase 1 to exit, removes the app, stops the bundled adb server, then
   deletes the data-root targets with a bounded retry. `keep` preserves `config.json` + `logs/`;
   `--wipe` takes the whole root. Anything still locked is registered for delete-on-reboot and written
   to a residue report. The copy then registers *itself* the same way and exits.

**adb is reaped before the delete, because Windows will not delete a running executable's image.** The
recursive delete reaches `dependencies\adb\adb.exe`, and if the adb server is alive that file cannot go.
`linux_service.rs` has reaped adb on teardown all along; the Windows uninstall path did not, and the
result was that **2315 files survived a `--wipe`** — measured three times, same count. `kill-server`
talks to the daemon over its loopback socket rather than terminating a process, so the elevated cleaner
can stop a server the user's own medium-integrity session started.

**The delete continues past failures instead of aborting on the first one.** It used to call
`std::fs::remove_dir_all`, which stops at its first `Err` — so one locked `adb.exe` cost the entire tree,
including `logs\` and `wsscrcpy.db*`, which nothing was holding. `remove_tree_collecting` walks
depth-first, removes what it can, and returns what it could not, **children before parents**. That
ordering is load-bearing: the delete-on-reboot queue is processed in order and `MoveFileEx` cannot remove
a directory that still has contents.

**What survives is registered for delete-on-reboot and reported.** Survivors go through `MoveFileEx` with
`MOVEFILE_DELAY_UNTIL_REBOOT` (Win32 through the `windows` crate — deliberately *not* the usual
`cmd /c del` self-delete trick, which resolves a binary off PATH) and are listed in
`ProgramData\WsScrcpyWeb-uninstall-report.txt`. **The report sits beside the data root, never inside
it** — writing into the tree is exactly how #120 resurrected it as a 74-byte `launcher.log`. No file
means nothing survived. It falls back to `%TEMP%` when `C:\ProgramData`'s ACL refuses a non-elevated
cleaner, and that fallback copy is *not* registered for deletion: a report that removes itself before
anyone reads it is no report.

The report exists because there is nowhere else for the answer to go. `ServerShutdownApi` sends its
HTTP 200 *before* the cleaner starts, the app then exits, and the cleaner runs with logging disabled
(`log::append` would `create_dir_all(<dataRoot>/logs)` and re-create what it just deleted). For the same
reason the browser overlay reports that the uninstall has **started**, not that it finished — the page
cannot learn the outcome, because the server it would ask is gone by the time one exists.

**The staged copy removes itself.** It is put in `%TEMP%` precisely so the original's image lock
releases, which leaves it the last process standing and unable to delete itself. The code described it
as "self-managing"; nothing managed it, so a full copy of the launcher accumulated per uninstall on any
machine that never runs Disk Cleanup. It now registers its own path for delete-on-reboot, guarded on the
filename *it* stamps rather than on its directory — `current_exe()` reports whatever casing the loader
resolved and `Path` equality is case-sensitive even on Windows, so a directory comparison would be a
coin-flip whose only symptom is the cleanup quietly not happening.

**Removal is `msiexec /x <ProductCode>`, not Update.exe.** Every real Windows install of this app is the
MSI, and Velopack refuses to uninstall one (#120). The ProductCode is discovered from the ARP
`UninstallString`, never hardcoded and never read from the key leaf — this app's key is literally
`MSI:WsScrcpyWeb`. `Update.exe --uninstall` remains the path when no MSI ARP entry exists.

**Phase 1 elevates the cleaner** with `ShellExecuteExW(verb="runas")` — the same hand-off §30 uses for
`--request-uac`. Removing a per-machine MSI needs an elevated token, and without one `msiexec` answers
`Error 1730` and the uninstall silently does nothing (item 128, measured on beta.119). The prompt fires
in phase 1, while the app the user clicked is still alive, rather than later from a detached temp
binary. Elevation is requested **only** when it is needed — an MSI install *and* a non-elevated process —
so a per-user Velopack install and an already-elevated process spawn exactly as before.

**A declined prompt deletes nothing** and returns `1223` (`ERROR_CANCELLED`), never 0. More generally,
**a failed uninstall deletes nothing** (#655): the data root is only touched after removal is confirmed,
and the log says the app is still installed and can be removed from Add/Remove Programs. Before #655 a
refused uninstall gutted the install and reported success.

### 19.3 API Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/service/status` | Returns current service state (installed, running, mode). Always 200. |
| POST | `/api/service/install` | Install the service. Triggers UAC. Returns 501 if not a Velopack install. |
| POST | `/api/service/uninstall` | Uninstall the service via the operation-server pattern (no UAC). |
| POST | `/api/service/install-system-wide` | (Linux) Relocate a local install to a machine-wide `/opt` install under one `pkexec` prompt; re-execs from `/opt` through a relaunch-only `--linux-apply` helper started in its own `systemd-run --user` unit (`systemWideRelaunchPlan`), so it survives this instance's exit even when the instance itself runs in a transient unit (#772). A declined prompt answers `403 reason: 'uac-declined'` (below). |
| POST | `/api/service/uninstall-app` `{keep}` | **(Linux + Windows)** Complete app uninstall — see 19.2b. On Linux it cascades through any service + `/opt` in one pass. `keep` preserves `config.json` + logs. |

**A declined elevation prompt is `403 reason: 'uac-declined'`, never a failure.** That holds for a Windows UAC **No** (`ServiceInstallError.isUacDeclined()`) and for a Linux polkit prompt that was canceled or not authorized. `pkexecDeclined` (`SystemdClient.ts`) classifies the polkit case: GNOME exits 126, KDE exits 127 "Not authorized", and a 127 whose stderr names a real error stays a failure. The awaited system-service install checks `pkexecDeclined` on its runner's exit code directly. `runPkexec` throws `PkexecDeclinedError` for a decline, and both handlers that call it check for that type: `install-system-wide` here and `POST /api/updates/apply` for a machine-wide update (§22.5). Neither matches the message text. Every page that starts one of these maps the reason through `reasonToUserMessage` (`src/app/client/serviceFailureMessage.ts`), so a decline always reads "Administrative privileges were declined. Try again and approve the prompt." The pages are Settings → Service, Server and Updates, the update chip, the system-wide update banner and the first-run welcome modal. `isElevationDeclined` in the same module recognizes the 403. The first-run "install for all users?" modal (`SystemWideInstallModal`) has no status line of its own and closes on the click, so `runSystemWideInstall` hands a decline on to the welcome modal as its `notice`, shown in its status area; any other failure opens the welcome modal with no line. A canceled prompt does not write the `system-install-declined` marker, so the offer returns on the next launch; only **no, me only** (`POST /api/service/decline-system-wide`) writes it. `uninstall`'s Linux system-scope teardown from a non-root instance is awaited through the same runner and answers a decline the same way, with `installMode` untouched (19.5). The detached teardowns that remain (`uninstall`'s other Linux cases, which raise no prompt, and `uninstall-app`) answer before any prompt appears, so they cannot carry the reason. The Linux `uninstall-app` helper relaunches the app on a decline (Complete uninstall, below).

**In a container** `GET /api/service/status` answers at once with `{ supported: false, docker: true }`, without probing the host for a unit, an `/opt` install or a decline marker, and every POST above answers 409 `reason: unsupported` naming `docker rm` (§26.5).

### 19.4 Config.json Port Discovery

The mtime-based discovery mechanism replaces the old `discoverServicePort` approach. Both install and uninstall flows use it:

- **Install:** `ServiceOperationModal` polls `/api/service/status` until the service-mode Node starts and writes a fresh `webPort`.
- **Uninstall:** `ServiceOperationModal` monitors `config.json` mtime. When the fresh user-session launcher writes its port, the mtime changes and the modal reads the new value.
- The operation-server exposes `/api/discover` for the browser to detect when the fresh launcher is ready.
- **A hand-off always puts a different process on the port, and the per-instance token (§24, layer 3) belongs to one process.** Once the new process answers, every poll the old page makes is refused `403 {"error":"forbidden","reason":"missing or invalid token"}`. Both polls treat exactly that refusal as proof that a new process now serves this origin and reload to receive its token (`isStaleTokenRefusal`; for the install poll it is `classifyInstallPoll`'s `tokenRejected`, checked after a known port shift, in `src/app/client/installHandoffPoll.ts`, the one install poll Settings → Service and the first-run welcome modal share since 2026-10-06). The install hand-off owns that reload: while its poll runs, the device list's own stale-token check keeps retrying instead of reloading (`isInstallHandoffInProgress`, 0.5.11, #983), so the page says it is switching over (the welcome modal's `service mode active. switching you over…`, Settings → Service's `reconnecting…`) before it reloads. Before #772 both read it as "not ready yet" and ended in "port discovery timed out" / "fresh instance not detected". Any other 403 does not match. The in-app update's reconnect poll (`reconnectAfterApply.ts`) takes the same refusal the same way since D15; `isStaleTokenRefusal` lives in `src/app/client/staleToken.ts`, shared by every hand-off poll.

### 19.5 Linux Service Mode (systemd)

On Linux the service is a systemd unit managed by `SystemdClient` (`src/server/service/SystemdClient.ts`) — the cross-platform `ServiceClient` counterpart to the Windows `ServyClient`. The install UI offers two **scopes**:

| Scope | Unit file | Elevation | Starts | Notes |
|-------|-----------|-----------|--------|-------|
| **user** | `~/.config/systemd/user/<name>.service` | none | at login | `loginctl enable-linger` (best-effort) keeps it running after logout; a `~/.config/autostart/ws-scrcpy-web-tray.desktop` autostarts the tray |
| **system** | `/etc/systemd/system/<name>.service` | `pkexec` (one prompt) | at boot | hardened for SELinux + own root-owned deps (below); no tray autostart (headless-dominant) |

The unit body (`renderUnitFile`) is `Type=simple`, `Restart=on-failure` / `RestartSec` (5s user, 2s system — the shorter system value drives the desktop port-takeover retry), with `StartLimitIntervalSec`/`StartLimitBurst` in `[Unit]` (systemd silently ignores them in `[Service]`), and `StandardOutput`/`StandardError=append:` to the log. `WantedBy` is `default.target` (user) or `multi-user.target` (system). Running state is read with `systemctl is-active` (machine-readable), not `systemctl status`.

**System scope — SELinux + its own deps.** A system unit runs under the `init_t` domain, which SELinux (e.g. Fedora enforcing) forbids from exec'ing a `user_home_t` AppImage — and a root service has no `HOME`. So a system install (the `installSystemService` core in `systemServiceCli.ts`, run as root via `sudo … --install-system-service` headless or one awaited `pkexec … --install-system-service` from the desktop) stages everything into a root-owned `/opt/ws-scrcpy-web/` tree:

- `WsScrcpyWeb.AppImage` → labeled **`bin_t`** (persistent `semanage fcontext` + `restorecon`) so `init_t` may exec it. `dependencies/` beside it starts **empty and root-owned**, and the service provisions node, adb and scrcpy-server into it itself, as root, so it runs its **own** deps instead of reaching into a user's home (never a copy of the user's tree: D14, below).
- **A root helper runs from `/opt`, never from `/var/lib` (FD1, FD2).** The launcher keeps its helper copy in `<dataRoot>/control/operation-server/`, which for the system service is under `/var/lib`, labeled `var_lib_t`. `init_t` may not *execute* `var_lib_t`, so a `systemd-run --system` unit started from that copy dies `status=203/EXEC` with the AVC `{ execute } … init_t … var_lib_t`. On stock Fedora 44 that broke the system-service uninstall (row 14.5) and the root self-update (row 6.6), and the failed update left the service stopped. The two root call sites (`UpdateService.applyUpdate`'s system-service branch and `ServiceApi.handleAppUninstall`) therefore pass the helper through `stageSystemHelper` (`src/server/service/systemHelper.ts`). It copies the helper to `/opt/ws-scrcpy-web/control/ws-scrcpy-web-launcher` (temp sibling + rename, mode 0755), which inherits the tree's `bin_t`, and runs `restorecon` where SELinux is present. It does nothing unless it is root on Linux, and if the copy fails it returns the old path with a warning. The `/opt` AppImage itself is not used for these helpers, as the service teardown uses it: the app uninstall kills the app's processes and removes `/opt`, and a helper served from the AppImage's FUSE mount could lose that mount mid-run. A plain ELF under `/opt` keeps running after it is deleted.
- Config + logs live in **`/var/lib/ws-scrcpy-web`**, which the policy's built-in `/var/lib(/.*)?` rule labels **`var_lib_t`** automatically — **no custom rule** (a `restorecon` is belt-and-suspenders). `/var/opt` was impossible: Fedora's `file_contexts.subs_dist` aliases `/var/opt → /opt`, so semanage rejects a `var_lib_t` rule beneath it — the bug that broke the system install on every SELinux distro since beta.41.
- The unit's `Environment=` sets `DATA_ROOT=/var/lib/ws-scrcpy-web` + `DEPS_PATH=/opt/ws-scrcpy-web/dependencies` (`buildServiceUnitEnv`), and a seeded `config.json` (`buildSystemSeedConfig`: `installMode=system-service`, `firstRunComplete=true`, the installing user's `webPort`) lands in `/var/lib/ws-scrcpy-web` so the service boots a correct, persistent config on the same port — no stray WelcomeModal, and it survives reboot. **The unit does not pin the port.** Until 2026-10-04 it also set `WS_SCRCPY_WEB_PORT=<install port>`, so a Settings port change (ConfigApi writes `config.json`, exits 75, and the launcher respawns Node with the unit's environment) came back on the install port and wrote it over the user's choice. Now `config.json`'s `webPort` is the only source, and a Linux system service treats it as **exact** (`reconcileWebPort.ts`; the instance is recognized by the unit's own `WS_SCRCPY_SERVICE=1` + `DATA_ROOT=/var/lib/ws-scrcpy-web`, `isLinuxSystemServiceInstance`): no walk forward. During the page's install the user's own copy still holds the port for a moment, so the service fails its bind, exits non-zero, and `Restart=on-failure` brings it back every 2 s (10 starts in 60 s) until the port is free — the job the pin did. The Windows service and the Linux user service still walk forward. Because an exact port held by another program would keep the service down, Settings refuses one before writing anything: on this instance `PATCH /api/config` and `POST /api/settings/batch` answer **409** `port N is in use; the system service binds its port exactly, so pick a free one` (the holder may be another copy of this app) (`api/systemServicePortGuard.ts`, probing with the reconcile's own `findAvailablePort(N, N)`; ports the process itself listens on are not probed). The batch refuses before its WAL row and before any sibling change, in the rejected-apply shape the dialog shows as "couldn't save HTTP port: …". A unit installed before the change still carries the pin; the system service **ignores** `WS_SCRCPY_WEB_PORT` (one info line), so such an install heals on its first update to this build. The line itself is removed by a later system-service self-update (`linux_apply.rs`, `unpin_system_unit`, then `daemon-reload`) or a reinstall. The whole label step is isolated with a trailing `|| true` so a non-SELinux host doesn't abort the install.
- **Modes never come from the caller's umask (D8).** pkexec keeps the desktop user's umask, which is `0002` on Ubuntu (user-private groups), so every root `mkdir` came out 775 and `assertSafeRootDir` then refused the install's own directories. The one-shot sets `process.umask(0o022)` before it runs (`index.ts`), each root directory is made with `mkdir -p -m 0755`, and the machine-wide install script starts with `umask 022` and `chmod 0755`s `/opt/ws-scrcpy-web`. `ensureSafeRootDir` repairs the one shape an older install left behind, a real `root:root` directory that is group- but not world-writable (`chmod g-w`), and then re-runs `assertSafeRootDir`; a symlink, a non-root owner, a non-root group or a world-writable directory is still refused. A refusal goes to **stderr**, which `ServiceApi` shows the user (it falls back to stdout for an older one-shot).
- **`/var/lib/ws-scrcpy-web/logs` is created at install (D9).** The unit's `StandardOutput=`/`StandardError=append:` target lives there, and systemd does not create an `append:` target's parent: without it the unit failed at step STDOUT (status 209) on every clean host, while the CLI still exited 0.
- **The install checks that the unit started (item 159).** `enable --now` returns once systemd queues the start, and `Type=simple` reads `active` the instant it forks, so the CLI used to exit 0 on a unit that could never run. `verifyServiceStarted` now polls `systemctl show` once a second. A systemd setup failure (the main process's last exit was status 200–245, systemd's own codes: 209/STDOUT was D9, 203/EXEC a binary it cannot run) or a `failed` unit fails the install at once. Whether "running" can be proved depends on the port. If the http port was **free** before the start (headless `sudo`), success needs the unit `active`/`running` **and** a TCP connect to `127.0.0.1:<port>`, within 120 s (the first start also provisions the service's dependencies). If it was **held** (the page's install: the user's own copy is still serving and exits 1.5 s after the one-shot returns), the service cannot bind yet and may retry on the busy port, so the install passes after 6 s without a setup failure, and the page's install poll (`classifyInstallPoll`) waits for the service to answer. A failure exits 1 with the reason, the unit's journal tail and the tail of `service.log` on stderr, which `ServiceApi` shows the user (D8). The unit is left installed so `systemctl status` can be read.
- **The one-shot never opens `Config` or the store (D7b).** Under pkexec (and `sudo`) the env resolves the data root to `/root/.local/share/WsScrcpyWeb`, and `Config.getInstance()` opened `wsscrcpy.db` there. A missing `--port` takes the default `webPort`.
- **Root never stages or trusts a user-owned dependencies tree (D14).** beta.145 had the desktop caller pass its dependencies as `--deps-source` and the one-shot `cp -a`'d them into `/opt/ws-scrcpy-web/dependencies`; `-a` kept the user's ownership, so the root service exec'd a `node` the desktop user could replace: a local privilege escalation. Now the install copies only the AppImage, removes any existing staged tree and recreates it empty and 0755 (checked by `ensureSafeRootDir`), and the service provisions its own dependencies as root. `--deps-source` is no longer passed or read. For machines installed on 145, the launcher's `root_trust_guard::guard` runs whenever it starts as root: before `resolve_node_with`, it walks `DEPS_PATH` without following links and deletes the whole tree if any entry is not owned by uid 0, is group- or other-writable, or is a symlink that leaves the tree (a walk that fails counts as unsafe). The service then re-provisions, so a 145 system service repairs itself on its first start after updating.
- **Dependency archives never keep their recorded owners (D16).** Run as root, GNU tar restores each entry's archived owner by default, and nodejs.org's Linux tarballs record uid/gid 1001; libuv's `copyFile` then kept that owner when `copyDirContents` copied the tree into `dependencies/node`. So the root service provisioned a `node` a real uid-1001 account could replace, and `root_trust_guard` removed it on the next start only for the service to recreate it the same way. Both extractions (`DependencyManager.installNodejs`, `NodePtyResolver`) now pass `tarExtractArgs` (`--no-same-owner --no-same-permissions`: the extracting process owns every entry and its umask sets the modes), and, when the process is root on Linux, `ensureRootOwnedTreeIfRoot` walks the extracted tree before it is copied in and the destination after, lchowns anything not root:root, drops group/other write from non-symlinks, and throws if a re-walk still finds one. A no-op for any other user and on Windows.
- **The `/opt` AppImage is always a fresh root-owned file (D14b).** Every script that puts the binary in `/opt` (machine-wide install, machine-wide update, the system install) runs `install -o root -g root -m 0755 <source> <target>.new` and renames it over the target. Before the fix the machine-wide update `mv`'d the user's own staged download into `/opt`, so the binary every user launches, and a root system service's ExecStart, stayed owned by that user; the system install's `cp` onto the existing file kept that owner. A fresh inode is required, not a `chown`: a `chown` leaves any fd the user already holds writable. The machine-wide scripts also remove and rewrite `VERSION` 0644 under `umask 022`; the system install writes no `VERSION` and only re-owns one that already exists (see the next bullet). The update's `.bak` is re-owned to root. For machines already in that state, `root_trust_guard::guard_opt_install` runs when the launcher starts as root from `/opt/ws-scrcpy-web/*.AppImage` and replaces a non-root-owned or group/other-writable binary the same way. A machine-wide install with no system service never runs as root, so it is repaired by its next machine-wide install or update. That is deliberate (item 161, decided 2026-09-30), and no in-app repair was built for it. The exposure is limited to machines that took a machine-wide in-app update before beta.146 and have no system service. A repair from the running app could only re-own the file; it could not show that the bytes are still the ones we shipped, since the user who owned the file could have changed them. The next update or install-for-all-users writes a fresh root-owned file from a clean download, which fixes both. Reusing the machine-wide install script from `/opt` was also ruled out: its last step deletes its source, and from `/opt` that is the installed binary itself.
- **`VERSION` names what `/opt` actually holds.** Only the machine-wide desktop scripts write `/opt/ws-scrcpy-web/VERSION`; a headless system install writes none, and with none the bootstrapper (`linux_service::bootstrap_decision`) always runs the `/opt` copy. The in-app update of a system service swaps the binary and does not write it either, so where a machine-wide install came first, VERSION kept naming the old version, and a home AppImage newer than that but older than the real `/opt` binary was offered as an `/opt` update: a downgrade. `guard_opt_install` now also rewrites a VERSION that differs from the running `/opt` binary's own version, as a fresh root-owned 0644 file (`version_rewrite`, `write_fresh`). That runs on every root start from `/opt`, so the restart after an update corrects it. A missing or empty VERSION is left alone: creating one would start offering home builds as `/opt` updates on hosts that never had a machine-wide install.

**Uninstall — out-of-cgroup teardown.** Calling `systemctl stop` from inside the service unit's own cgroup would kill the calling process mid-operation (item 32). So `ServiceApi` launches the teardown entry via `systemd-run` (its own transient unit / separate cgroup) — the staged `/opt` AppImage for system scope, the home launcher for user scope — with `--linux-service-teardown --scope <user|system> --unit <name>`; `linux_service.rs` then runs, best-effort: `stop` → `disable` → `reset-failed` → remove the unit file → (system scope) `rm -rf /opt/ws-scrcpy-web` + `/var/lib/ws-scrcpy-web` + `semanage fcontext -d` the `/opt` `bin_t` rule → `daemon-reload` → reap the escaped adb daemon. **Ordering against `installMode`:** user scope, and system scope served by the root service itself, raise no prompt, so `ServiceApi` reverts `installMode` to local first and then spawns the teardown detached (the teardown stops the unit this process may be running in, so nothing after the spawn is guaranteed to run). System scope from a **non-root** instance sits behind a polkit prompt, so `ServiceApi` awaits `pkexec systemd-run --system …` through `runElevated` instead: pkexec exits once the prompt is answered and `systemd-run` (no `--wait`) once the teardown unit has started, so the exit code is the prompt's outcome. Only exit 0 reverts `installMode` and answers `shutting-down`; a declined prompt (`pkexecDeclined`) answers `403 reason: 'uac-declined'` and any other failure `500 reason: 'servy-failure'` with pkexec's stderr, both leaving the unit installed and `installMode` at `system-service`. Before 2026-10-07 this case also reverted first and spawned detached, so a canceled prompt left the unit installed under a config that said local, and a page told the service was shutting down. **User scope** then relaunches the home AppImage in local mode via `systemd-run --user --collect` (path read from the `<dataRoot>/control/local-appimage` marker); **system scope** does not auto-relaunch (the admin relaunches their own AppImage). A **system** teardown logs to stderr only, from the first line of `run()` (`teardown_logs_to_stderr` → `log::route_to_stderr`): it runs with `DATA_ROOT=/var/lib/ws-scrcpy-web` and always deletes that tree, so a file log there was either deleted with it or, for every line after the `rm -rf`, re-created `logs/launcher.log` (D10, the D6 mechanism on this path). Its lines, including `system teardown: no auto-relaunch (admin re-launches manually)`, are in `journalctl -u 'wsscrcpy-teardown-*'`. A user teardown keeps its file log; it never removes its data root.

**Complete uninstall (beta.49).** Distinct from the service teardown above, `POST /api/service/uninstall-app {keep}` removes the *entire* app — any user/system service, a machine-wide `/opt` install, the user data root, the start-menu `.desktop` + icon, and the SELinux fcontext rules — in a single pass. `app_uninstall_commands` (`launcher/src/linux_app_uninstall.rs`) is a pure builder splitting the teardown into a `privileged` group (root-owned: `/opt`, `/var/lib`, `.desktop`/icon, fcontext) and an unelevated `user_owned` group (stray processes, user-scope unit, the `~/.local` data root). The stray processes are killed in-process over `/proc` (`kill_strays`), sparing the helper and its ancestors, not by `pkill -f`: the helper's own argv contains the app's names and `pkill` spares only itself, so it killed the helper before any later step ran (#769). The server that asked for the uninstall is handled by pid, not by name (D17): `ServiceApi` passes `--server-pid <process.pid>`. The helper records that process's `/proc` starttime at startup, and before the stray kill waits up to 10 s for it to exit (no `/proc` entry, a zombie, or a different starttime all count as exited), then SIGKILLs it. The server exits by itself 1.5 s after spawning the helper and logs `app-uninstall: local instance exiting` into the data root on the way. The seed node's command line is `/tmp/.mount_WsScrc<rand>/usr/bin/seed/node/node … dist/index.js`, and the AppImage mount point cuts the app name to `WsScrc`, so the name match missed it. The wipe then ran inside that 1.5 s, and the exit line re-created `logs/ws-scrcpy-web.log` (row 14.3, measured on 143 and 148). A server on `dependencies/node` carries the data-root path in its command line and was always caught. `--linux-app-uninstall` runs `user_owned` directly and elevates `privileged` per uid (mirroring the service-update split): a root system-service runs them directly; a non-root caller re-invokes the launcher under **one** `pkexec` (`--linux-app-uninstall-elevated`), and a declined prompt aborts before anything is removed, relaunching the app so the user is never stranded. On `keep=false` the whole-data-root `rm -rf` is lifted out of its group and runs **last** in the process (`split_data_root_wipe`). Every log line does `create_dir_all(<dataRoot>/logs)`, so the step's own "ok" line and the launcher's exit line used to re-create `logs/launcher.log` straight after the wipe (D6). A process that logs inside the root it is deleting (the unelevated helper, and the root-Direct helper whose `DATA_ROOT` is `/var/lib/ws-scrcpy-web`) now logs one line saying so, calls `log::disable()`, then runs the `rm`. The pkexec child never writes a log file: pkexec scrubs `DATA_ROOT` and sets `HOME=/root`, so its log root would be `/root/.local/share/WsScrcpyWeb`, a root-owned tree nothing removed (D7). `main.rs` spots a pkexec child by `PKEXEC_UID` and calls `log::route_to_stderr`. For `--linux-app-uninstall-elevated` every level goes to stderr and the parent relays each line into its own log as `elevated: …` (`run_relaying_stderr`). For any other pkexec'd run (Node's `--install-system-service`) only WARN/ERROR go there, because `ServiceApi` shows that stderr to the user as the failure text. The privileged group also `rm -rf`s that stray tree, unless it is the data root itself. As on Windows (§19.2b), a wipe that falls short leaves `<dataRoot>-uninstall-report.txt` **beside** the data root, never inside it; a clean wipe leaves nothing. `keep=true` deletes only the regenerable `dependencies`/`bin`/`control` subdirs — preserving `config.json` + `logs/` (at the data root's owner, `~/.local` or `/var/lib`) — and resets `installMode` so a later reinstall comes up clean.

### 19.6 Components

| File | Purpose |
|------|---------|
| `src/server/api/ServiceApi.ts` | REST endpoints; Windows `post-stop` handoff + Linux `systemd-run` teardown launch |
| `src/server/service/ServiceClient.ts` | Cross-platform service interface (`install`/`uninstall`/`status`/scope) |
| `src/server/service/ServyClient.ts` | Windows implementation (servy-cli) |
| `src/server/service/SystemdClient.ts` | Linux implementation (systemd; both scopes; `/opt` staging + SELinux labeling) |
| `src/server/service/systemTools.ts` | Absolute-path resolver for OS tools (`systemctl`, `pkexec`, `semanage`, …) — never a bare-name PATH lookup |
| `src/app/client/ServiceOperationModal.ts` | Browser-side transition modal with polling |
| `src/app/client/settings/tabs/ServiceTab.ts` | Service install/uninstall controls + scope radios (Settings → Service; moved out of `SettingsModal.ts`) |
| `launcher/src/operation_server.rs` | Rust binary that serves the transition page during uninstall/update (Windows) |
| `launcher/src/elevated_runner.rs` | Generates `post-stop.bat` with uninstall/update-apply logic (Windows) |
| `launcher/src/servy_recovery.rs` | (Windows, 0.5.11) Servy crash recovery. `health_install_args` adds `--enableHealth --heartbeatInterval 30 --maxFailedChecks 1` to the install (Servy 8.2 restarts a crashed child only with health monitoring on). `spawn_startup_repair` (service mode, from `supervisor.rs`, on a background thread) repairs a service registered before those flags: `servy-cli export` its stored config, set the four recovery fields, `servy-cli import` it back (no `--install`, so no SCM setting changes), then restart the service once, from a detached SYSTEM scheduled task, after the server answers on its port, so the host reads it; a repair needed again after that restart gives up rather than loop |
| `launcher/src/linux_app_uninstall.rs` | (Linux, beta.49) Pure `app_uninstall_commands` builder + `--linux-app-uninstall` dispatch for the in-app complete uninstall (getuid-aware `pkexec` elevation), plus the in-process stray-process kill (`kill_strays`, a `/proc` walk that spares the helper and its ancestors; #769) |
| `launcher/src/root_trust_guard.rs` | (Linux, D14/D14b) When the launcher runs as root: `guard` walks `DEPS_PATH` before any node is chosen and deletes the tree if any entry is not uid 0, is group/other-writable, or links out of the tree (the service then re-provisions it as root); `guard_opt_install` replaces a non-root-owned or group/other-writable `/opt/ws-scrcpy-web` AppImage with a fresh root-owned 0755 copy, resets `VERSION` to root 0644, and rewrites a `VERSION` that names a version other than its own (`version_rewrite`, `write_fresh`; an absent or empty one is left alone). Repairs system services installed on beta.145 and `/opt` binaries a pre-fix machine-wide update left user-owned |
| `launcher/src/linux_service.rs` | Out-of-cgroup systemd teardown + user-scope local relaunch (Linux) |

---

## 20. Launcher Architecture

The Rust launcher is the production entry point for MSI and AppImage installs — `ws-scrcpy-web-launcher.exe` on Windows, the same binary (no `.exe`) wired as the AppImage's `mainExe` on Linux. It replaces the `start.cmd` / `start.sh` scripts (which remain for dev mode only). The supervisor loop (20.1) is cross-platform; sections 20.2–20.7 are Windows-specific OS integration, and section 20.8 covers the Linux-only subcommands.

### 20.1 Supervisor Loop

The launcher's main loop is `run()` in `launcher/src/supervisor.rs`; `launcher/src/spawn.rs` builds and spawns the Node child:

1. Spawn Node as a child process: `node dist/index.js`
2. Redirect Node stdout/stderr to `<dataRoot>/logs/server.log` (thin crash-catcher; normal app output is in `ws-scrcpy-web.log`)
3. Wait for the child to exit
4. On exit code `75` or `.restart` marker: clean up old binaries, respawn
5. On normal exit (code 0): shut down
6. On any other exit (a crash), in local mode: restart the server after the same 2 s delay, logging `server crashed after <N>s up; restarting (attempt <k> of 3)`, up to **3 times in a row** (`MAX_CRASH_RESTARTS`). A server that stayed up 60 s or more (`CRASH_COUNT_RESET_UPTIME`) starts the count again. After the third restart the launcher logs `3 restart attempts, won't retry, review error logging` and shuts down. The installed service (`WS_SCRCPY_SERVICE=1`, set by both the systemd units and servy) does not restart a crash itself: it logs `running as the service; leaving the restart to the service manager` and exits, so systemd's `Restart=on-failure` or servy's recovery decides (item 163, beta.169; the pure decision is `decide_crash_restart`). Servy's recovery only works with health monitoring on, which installs before 0.5.11 lacked (section 19.1)

The supervisor also watches for the `.restart` marker at `<depsPath>/.restart`, written by the dependency updater after a Node.js update.

### 20.2 Tray Supervisor

`launcher/src/tray_supervisor.rs` manages the standalone tray helper (section 21):

- Spawns `ws-scrcpy-web-tray.exe` as a separate process on launcher startup
- Polls every 10 seconds; if the tray process has exited, respawns it
- Automatically recovers after user kills, upgrades, or mode changes
- Passes the current mode (local vs. service) and http port as arguments

On Linux there is no tray supervisor: the tray is a thread inside the launcher (`launcher/src/linux_tray.rs`, section 21.4), spawned from `supervisor::run` right after the Ctrl+C handler and sharing its `stop` flag. A confirmed exit from the tray menu is a stop request, and `wait_with_signal` sends Node **SIGTERM** first (Node's handler runs the same graceful teardown as the Settings button), killing only after `GRACEFUL_STOP_TIMEOUT` (15 s). That is 5 s past Node's own exit watchdog (`EXIT_WATCHDOG_MS`, 10 s in `src/server/index.ts`), so a stop that runs long is ended by the watchdog, which logs what held the process (`process.getActiveResourcesInfo()`, timers included) before it exits, and not by a SIGKILL that loses that line; at an equal 10 s the two raced on every slow stop. A healthy stop exits in about 2 s, after the 2000 ms prompt-settle hold: nothing else may keep the event loop alive, so a background timer such as the updater's periodic check is `unref()`'d (smoke row 12.10). One Ctrl+C in a terminal therefore reaches Node twice, as the terminal's SIGINT to the process group and the launcher's SIGTERM. Node ignores a repeat signal that comes within 2 s of the first (logged as `Ignoring <signal> <N>ms after the first signal: graceful shutdown is already running`), so the pair cannot cut the teardown short before its SQLite backup; a signal after that still forces the exit (`src/server/util/signalExit.ts`, smoke row 12.10).

### 20.3 Elevated Runner (UAC)

`launcher/src/elevated_runner.rs` handles operations requiring administrator privileges:

- Uses `ShellExecuteExW` with the `runas` verb for UAC elevation (no PowerShell intermediary)
- Generates `post-stop.bat` scripts for Servy's post-stop hook, with branches for `uninstall-pending` and `apply-update-pending` markers
- Spawns user-session launchers via `WTSQueryUserToken` + `CreateProcessAsUser` for the service-to-local transition

### 20.4 Job Object

`launcher/src/job_object.rs` creates a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. All child processes (Node, tray, operation-server) are assigned to the job. If the launcher is killed, Windows automatically terminates all children — no orphaned processes.

### 20.5 Single-Instance Mutex

The launcher acquires a named mutex at startup to prevent multiple instances. If the mutex is already held, the launcher exits immediately. This prevents the user from accidentally spawning duplicate servers.

### 20.6 Session ID Resolution

All Rust binaries use `common::session::active_interactive_session()` (in `common/src/session.rs`) to find the active user session. This replaces the earlier `WTSGetActiveConsoleSessionId` call with a `WTSEnumerateSessionsW`-based resolver that correctly identifies the interactive session even in RDP and fast-user-switching scenarios.

### 20.7 Console Window Flash Elimination

`launcher/src/hooks.rs` provides a `silent_command` helper that spawns processes with the `CREATE_NO_WINDOW` creation flag. All subprocess launches (Node, tray, ADB, operation-server) use this helper to prevent console window flashes during normal operation.

### 20.8 Linux Launcher Subcommands

On Linux the launcher binary is also the entry point for several one-shot, out-of-process operations, dispatched by argv at startup (each returns an exit code and skips the supervisor loop):

| Flag | Module | Purpose |
|------|--------|---------|
| `--linux-apply --staged <p> --target <p>` | `linux_apply.rs` | Swap a downloaded AppImage over `$APPIMAGE` and relaunch (local-mode update apply). Launched via `systemd-run --collect` so it survives the app's exit (item #27). |
| `--linux-apply --target <p> --wait-pid <n>` | `linux_apply.rs` | Relaunch-only (no `--staged`): wait for pid `<n>` to exit, then relaunch `<p>`. Used by a machine-wide-no-service update after its `pkexec` swap, and by `install-system-wide` to come back from `/opt`. Both spawn it through `buildDetachedSpawn` (`systemd-run --user --collect`), so it survives the app's exit even when the app itself runs in a transient unit (#772). |
| `--linux-apply … --service-restart <user\|system> --unit <name> [--relabel]` | `linux_apply.rs` | Service-mode update apply (item 39): stop the unit → swap → (`--relabel`, system scope) re-apply the `bin_t` label → start the unit. The relabel runs only when SELinux is active (`/sys/fs/selinux/enforce` exists). Otherwise it logs `SELinux is not active; no label to apply`; on Ubuntu the `chcon` fallback used to log an error there. System scope runs as root via `systemd-run` (no `--user`), so it self-updates headlessly with no `pkexec`. |
| `--install-system-service [--port N]` / `--uninstall-system-service [--keep-state]` / `--system-service-status` | `system_service_cli.rs` | Run the privileged system-service install/uninstall/status core as root (headless `sudo` or one awaited `pkexec` from the desktop); spawns the Node one-shot, which executes the `systemServiceCli.ts` core. |
| `--linux-service-teardown --scope <user\|system> --unit <name>` | `linux_service.rs` | Out-of-cgroup service-uninstall teardown (section 19.5). |
| `--local-takeover` | `supervisor.rs` | Forces local (non-service) mode for the instance the service-uninstall teardown relaunches. |

The Linux data root is resolved by `common/src/config.rs` (`DATA_ROOT` → `XDG_DATA_HOME` → `~/.local/share/WsScrcpyWeb`), mirroring the Node `resolveDataRoot`. The AppImage runtime itself is swapped to the static type-2 runtime at **build** time (`scripts/swap-appimage-runtime.mjs`), so it launches without host `libfuse2` (see the README "libfuse2" note).

### 20.9 Key Files

| File | Purpose |
|------|---------|
| `launcher/src/main.rs` | Entry point, argument parsing, single-instance mutex |
| `launcher/src/supervisor.rs` | Node supervisor loop: exit-code handling, `.restart` marker, the local-mode crash-restart limit |
| `launcher/src/spawn.rs` | Builds the Node child's command line and environment and spawns it |
| `launcher/src/tray_supervisor.rs` | Tray helper spawn + 10s poll respawn (Windows) |
| `launcher/src/linux_tray.rs` | Linux tray thread: eligibility, session-bus fix-up, hand-off to the stop flag |
| `common/src/tray_policy.rs` | Pure tray decisions shared by both trays: eligibility, session bus, labels, the ARGB icon |
| `launcher/src/elevated_runner.rs` | UAC elevation, `post-stop.bat` generation, user-session spawn |
| `launcher/src/job_object.rs` | Kill-on-close job object for child process cleanup |
| `launcher/src/operation_server.rs` | Transition-page HTTP server for service install/uninstall |
| `launcher/src/hooks.rs` | `silent_command` helper with `CREATE_NO_WINDOW` |
| `launcher/src/linux_apply.rs` | Linux update-apply: local swap + relaunch, and `--service-restart` |
| `launcher/src/linux_service.rs` | Linux service teardown + user-scope local relaunch |
| `launcher/src/paths.rs` | Path resolution (`dataRoot`, `depsPath`, `logsDir`) |
| `launcher/src/log.rs` | Launcher-side logging to `launcher.log` |
| `common/src/config.rs` | Shared data-root resolution; Linux `DATA_ROOT`/XDG, fails loudly instead of `/tmp` |
| `common/src/session.rs` | `active_interactive_session()` — `WTSEnumerateSessionsW`-based resolver (Windows) |

---

## 21. Tray Helper

`ws-scrcpy-web-tray.exe` is a standalone Rust binary that shows a system tray icon. It is supervised by the launcher (section 20.2) rather than running as an in-process thread.

### 21.1 Lifecycle

- Spawned by the launcher's tray supervisor on startup
- Acquires a per-session named mutex to prevent duplicate tray instances
- If the mutex is already held (e.g., from a prior launcher run that didn't clean up), the new instance exits and the supervisor retries on the next poll cycle
- On launcher shutdown, the job object kills the tray process automatically

### 21.2 Mode-Aware Behavior

The tray text and tooltip reflect the current operating mode:

| Mode | Tray text |
|------|-----------|
| Local (user-mode) | "ws-scrcpy-web (local)" |
| Service | "ws-scrcpy-web (service)" |

The tray provides:
- **Open in browser** — launches the default browser to `http://localhost:<port>`
- **Balloon notifications** — shown on startup and mode transitions

### 21.3 Key Files

| File | Purpose |
|------|---------|
| `tray/src/main.rs` | Tray entry point, per-session mutex, menu, balloon notifications |
| `common/src/tray.rs` | Tray event loops: Win32 (Windows) and ksni (Linux) |
| `common/src/tray_policy.rs` | Shared labels, eligibility, session-bus detection, the ARGB icon |

### 21.4 Linux tray (in-process)

Linux has no `ws-scrcpy-web-tray` binary. `common::tray::run`'s Linux implementation is a StatusNotifierItem over D-Bus built on `ksni` (pure Rust, `blocking` + `async-io`, no tokio and no C libraries — the `tray-icon`/libappindicator route P4a tried pulled GTK and broke `cross check`), run on a thread the launcher spawns for local and user-scope-service runs.

| Aspect | Behavior |
|--------|-----------|
| Eligibility | `tray_policy::should_spawn_tray(installMode, session bus)` — never for `system-service`; needs `DBUS_SESSION_BUS_ADDRESS` or `$XDG_RUNTIME_DIR/bus` (the launcher exports the address from the socket when a user unit's environment lacks it). |
| No host | `spawn()` fails when no `org.kde.StatusNotifierWatcher` is on the bus (stock GNOME, Fedora Workstation): one info line in `launcher.log`, `TrayAction::Cancelled`, nothing else. Settings → Server is the exit path there. |
| Icon | `assets/tray-icon-22.argb`, a committed 22×22 ARGB32 pixmap (`assets/TRAY-ICON-ARGB.md`), pinned by a unit test. |
| Menu | **Open ws-scrcpy-web** · separator · **Exit…** → **stop the server and quit** / **cancel**. The submenu is the confirmation (ksni has no dialog; `zenity` would be an external binary). Left-click = Open. |
| Open | `/usr/bin/xdg-open http://localhost:<port>` — absolute path, never PATH; the port is re-read from `config.json` on every click. |
| Exit | Flips the supervisor's `stop` flag → SIGTERM to Node → graceful teardown → exit 0 → launcher exits → the thread's ksni handle drops and the icon disappears. Not the `/api/server/shutdown` POST: that is behind the per-instance token (see todo item 114). |

---

## 22. In-App Updater (Velopack)

The in-app updater uses [Velopack](https://velopack.io/) to apply full-application updates (as distinct from the runtime dependency updater in section 13, which handles Node/ADB/scrcpy-server).

### 22.1 UpdateService

`src/server/UpdateService.ts` wraps the Velopack `UpdateManager`:

- **Check:** Finds the release to read first (`src/server/updateFeedResolver.ts`). It pages this repo's GitHub releases (`api.github.com/repos/<githubOwner>/ws-scrcpy-web/releases?per_page=100`) and skips drafts and prereleases, so flagging a release as a prerelease is a rollback lever. From what is left it takes the highest version carrying the selected channel's Velopack feed, `releases.<channel>.json` (`releases.stable.json` or `releases.beta.json`). `channel` is resolved at load by `Config.ts` `resolveChannel`, in this order. (1) A valid `app_settings` `channel` row: if it is pinned (`channelPinned` is `true`) or says `beta`, that row; if it is an unpinned `stable`, the build's default (`defaultChannelForVersion`: beta on a `-beta` version), **without consulting `config.json`**. An unpinned `stable` cannot be told from one left behind by an earlier install whose data folder was kept (v0.1.30-beta.205 came up on stable that way, 2026-10-08). (2) No row, or an invalid one: `config.json`'s `channel` if it says `beta`; if it says `stable`, the build's default. The MSI install hook keeps an existing `config.json`, so a kept one is as stale as a kept row, and on a stable build `stable` is the default anyway. (3) Otherwise the build's default. Every channel write goes through `updateAppConfig` -- the Updates tab's Save, `PATCH /api/config`, `PATCH /api/updates/config` and `keepChannelAcrossApply` -- which stores the `channel` row and `channelPinned` in one SQLite savepoint, so neither lands without the other. `channelPinned` is not an `AppConfig` field and no API accepts it as a key; nothing is rewritten at boot. Velopack is then handed that release's download folder as an explicit `HttpSource`. The repo URL is never given to Velopack directly: it would become a `GithubSource`, which reads only the 10 newest releases, so a stable install went blind to its own release once ten betas followed it (#835). Each page is cached with its ETag, and a 403/429 is answered from the last good result. `HttpSource` adds `localVersion`, `id` and `stagingId` to each feed request; `PRIVACY.md` documents them.
- **Download:** Downloads the update delta/full package with progress reporting to the browser via WebSocket events.
- **Apply (Windows):** Calls `UpdateManager.waitExitThenApplyUpdate()`, which signals the launcher to exit, apply the update, and relaunch. **On Linux this Velopack path is inert** — its `UpdateNix apply` aborts before touching any file — so `applyUpdate()` branches to a download-and-swap flow instead (section 22.5).
- **Pre-apply hygiene (`preApplyHygiene`, every platform, at the apply's point of no return):** closes every open stream with 1001 and waits up to 3 s for the stay-awake settings they held to go back (`closeStreamsBeforeAdbStops`, section 9.1), then `adb kill-server` on `config.adbPath`; on Windows, the same own-adb reap graceful shutdown uses (section 9.1, `src/server/util/reapOwnAdb.ts`: only processes whose executable path is `config.adbPath`, each `taskkill /F /PID <pid> /T`), logged as `preApply: reaped N own adb process(es)`; then a 250 ms settle. It exists because the app's adb daemon once held a cwd handle on `<installRoot>\current\` and Velopack's swap gave up with "one or more running processes prevented it". Only the app's own daemon can hold that handle, so only it is stopped: through beta.181 this step was `taskkill /F /IM adb.exe /T`, and every update also killed Android Studio's adb and any other install's.
- **When the hygiene and the hand-off markers run (2026-10-06).** `enterPointOfNoReturn` runs the hygiene, then writes the two hand-off markers (`control/apply-update-pending`, `control/suppress-browser-open`), immediately before each path hands the swap over:
  - Windows service mode: just before `waitExitThenApplyUpdate`.
  - Windows local mode: after `apply-update-verify.json` is written, just before the operation-server is spawned. A manifest that cannot be written fails the apply before this point: `applyUpdate` throws, the API answers 500 and the server keeps running with its streams and adb untouched. (Until the U1 merge that failure was answered like a hand-off, so the server exited without an update.)
  - Linux, every mode: after the AppImage download and its `SHA256SUMS` check and, on a machine-wide install, after the `pkexec` swap, just before the `--linux-apply` helper is spawned (section 22.5).

  Until then it ran first thing in `applyUpdate`. So a canceled password prompt, a failed download or a bad checksum left the server running with adb stopped and every stream closed, and with markers telling the next start an update was under way. One failure can still follow the hygiene and leave the server up: `waitExitThenApplyUpdate` throwing in Windows service mode. Its hand-off markers are removed, as on the other failed paths, and a second apply started while one is running is refused (`apply already in progress`). adb then comes back by itself: the failed apply lets it start again (section 9.1), and the next adb call, at the latest the next device poll, starts the daemon. New streams are accepted, but the streams that were closed stay closed.
- **A settings change reaches the running service (beta.179).** `channel`, `githubOwner` and
  `updateCheckIntervalMinutes` live in `config.json`, but the timer and the feed belong to the running
  `UpdateService`, so every route that writes them also calls `applyUpdaterConfigChange(svc, before, after)`
  (`src/server/updaterConfigSync.ts`): `PATCH /api/updates/config`, the Settings Save (`POST /api/settings/batch`)
  and `PATCH /api/config`. A channel or owner change starts `reconfigure`; an interval change re-times the timer
  (`restartTimer`) without waiting for that check, so a change of both applies both. The batch and `ConfigApi` run
  it in the background and skip it when the same save moves `webPort`, because the restart reads the new values
  anyway. Before beta.179 only the first route did this, so a Settings save kept the old interval and channel until
  a restart (qa-harness, row 6.11). `autoUpdate` needs nothing: `runCheck` reads it at every check.

### 22.2 Upgrade Server

During the Velopack apply phase, the Rust launcher spawns an **upgrade-server** — a minimal HTTP server (in `launcher/src/operation_server.rs`) that serves a static "Updating, please wait..." page on the same port. This prevents the browser from showing a connection error while the update is being applied.

The upgrade-server's wind-down probe detects when the new Node process is ready:
1. Polls `http://localhost:<port>/api/service/status` (or the root endpoint) periodically
2. When the new Node responds, the upgrade-server sends a redirect to the browser and shuts down
3. If the port changes during the update (e.g., the old port is no longer free), the upgrade-server detects this via the `config.json` mtime mechanism and redirects to the new port

### 22.3 Update Markers

| Marker file | Written by | Read by | Purpose |
|-------------|-----------|---------|---------|
| `control/apply-update-pending` | Node (UpdateService) | `post-stop` handler | (Windows) tells the post-stop step to run the Velopack apply |
| `control/apply-update-verify.json` | Node (UpdateService) | `operation_server.rs` | (Windows local-mode) SHA256 manifest the operation-server verifies before applying a downloaded nupkg update |
| `control/local-appimage` | Node (install) | `linux_service.rs` | (Linux) home AppImage path, used to relaunch local mode after a user-scope service uninstall |
| `.restart` | Node (DependencyManager; `scheduleRestart` in `restartRequest.ts` for a port change and Settings → Server's **restart server**) | Launcher supervisor | Triggers a Node respawn after dep updates, a port change or a restart request |

### 22.4 Dev Mode

**Dependency updates work from source, the same as in an installed build.** They did not always: a `requiresLauncher` flag on the Node.js and ADB definitions blocked them whenever the packaged Rust launcher was absent — which is every source checkout — because extraction shelled out to the launcher's `--unzip` subcommand. `autoInstallMissing` skipped those two dependencies with a single info-level log line, and the panel disabled their apply buttons via `canUpdate: false`.

Extraction moved in-process (`src/server/zipExtract.ts`), so nothing is gated on a packaged binary any more. `requiresLauncher`, the `launcher-required` `UpdateResult` reason, and the 503 branch that rendered it were all removed together — they existed solely to describe that limitation. `canUpdate` remains on the wire because the dependency panel reads it, but nothing sets it false today.

The restart half was never the problem: `scripts/dev-supervisor.mjs` mirrors `launcher/src/supervisor.rs`'s `decide_restart` semantics, so the exit-75 / `.restart` handshake in §22.3 works identically under `npm start`.

Where dev and an installed build genuinely differ is the dependencies path, not the code: on Windows both resolve to `%PROGRAMDATA%\WsScrcpyWeb\dependencies\`, so a source run and an MSI install share one folder; on Linux a source run falls back to `<repo>/dependencies` while an install uses `<dataRoot>/dependencies`. See `dependencies/README.md`.

### 22.5 Linux Apply (download + swap)

Velopack's `UpdateNix apply` is inert on the AppImage layout — it re-derives its own locator and aborts in under a millisecond, before touching any file (diagnosed on Fedora; see CHANGELOG v0.1.30-beta.27). So on Linux `applyUpdate()` does **not** delegate to Velopack. For every Linux install mode it instead:

1. Downloads the published AppImage for the target version from the GitHub release and verifies it against the release `SHA256SUMS`.
2. Only once that succeeded (and, machine-wide, the `pkexec` swap below): closes the open streams, stops adb and writes the hand-off markers (`enterPointOfNoReturn`, section 22.1). A failed download or a checksum mismatch throws before this, and adb, the streams and the markers stay as they were.
3. Hands off to the launcher's `--linux-apply` helper (section 20.8), launched via `systemd-run --collect` so it survives the app's own exit (separate cgroup — item #27).
4. Spawns the operation-server (22.2) to serve the "updating…" transition page.

The helper shape is selected by `installMode`:

| Mode | Helper args | Behavior |
|------|-------------|-----------|
| local | `--linux-apply --staged <s> --target <t>` | back up + swap `$APPIMAGE`, relaunch |
| user-service | `… --service-restart user --unit <name>` | stop unit → swap home AppImage → start (user manager) |
| system-service | `… --service-restart system --unit <name> --relabel` | stop unit → swap the `/opt` copy → re-apply `bin_t` → drop a pre-2026-10-04 `WS_SCRCPY_WEB_PORT` pin from the unit file and `daemon-reload` (`unpin_system_unit`; only when the pin is there) → start (system manager, root, no `pkexec`). The helper is the OUTGOING version's launcher, so the line goes on the first update made FROM a version that has it; the pin is already ignored by the system service before then (§19.5). The helper runs from the `bin_t` copy at `/opt/ws-scrcpy-web/control/ws-scrcpy-web-launcher`, never the `var_lib_t` one in `/var/lib`, which `init_t` may not execute (FD2, §19.5) |

**Machine-wide, no service** (`$APPIMAGE` under `/opt/ws-scrcpy-web/` while `installMode` is not a service mode): the root-owned `/opt` binary is swapped by ONE `pkexec` (`buildMachineWideUpdateScript`, a rename swap, since `cp` would hit ETXTBSY on the running file), and then a relaunch-only helper (`--linux-apply --target <opt> --wait-pid <pid>`) runs unelevated. If that `pkexec` does not run, whether it was declined or failed, `applyUpdate` removes the staged download, leaves the status `ready` and rethrows. Nothing else needs undoing: the hand-off markers are not written yet, and adb and the open streams are untouched, because all three wait for the swap to succeed. A `PkexecDeclinedError` becomes `403 reason: 'uac-declined'` (§19.3), and any other error a 500.

Windows and the Windows-service apply path are unchanged (Velopack `waitExitThenApplyUpdate`).

### 22.6 Key Files

| File | Purpose |
|------|---------|
| `src/server/UpdateService.ts` | Velopack wrapper (check, download); Windows apply + Linux download-and-swap branch |
| `src/server/updateFeedResolver.ts` | Picks the release an update check reads: the selected channel's highest non-prerelease release, past Velopack's 10-release window; handed to Velopack as an `HttpSource` |
| `src/server/api/UpdatesApi.ts` | REST + WebSocket endpoints for the browser update UI |
| `src/server/updaterConfigSync.ts` | `applyUpdaterConfigChange`: the one step every config writer calls so a channel, owner or interval change reaches the running `UpdateService` |
| `src/server/util/reapOwnAdb.ts` | `reapOwnAdbOnWindows(adbPath)`: stops only processes running the app's own adb binary, by executable path; used by pre-apply hygiene and, through `shutdownHelpers.ts`, by graceful shutdown |
| `src/server/Config.ts` | `autoUpdate`, `updateCheckIntervalMinutes`, `channel` fields + control-marker paths |
| `launcher/src/linux_apply.rs` | Linux AppImage swap + relaunch + `--service-restart` |
| `launcher/src/operation_server.rs` | Upgrade-server and uninstall-server (shared binary) |

---

## 23. First-Run Modal Gating

`maybeShowWelcomeModal()` in `src/app/index.ts` orchestrates the first-run experience, with the pure port gate in `src/app/client/bookmarkGate.ts`, ensuring the user sees the right prompt on the right instance.

> **Not the only modal that can appear unbidden.** `startEmbedRequestWatch()` (raised from `src/app/index.ts`, home page only) polls `GET /embed-request` every 5 s, and shows the embed-consent prompt when another local app asks to frame this one. It is **non-dismissible** — the user must Approve or Deny — and it can appear over an idle home page with no action from them. It is not part of the first-run gate and is not sequenced against it. `stopEmbedRequestWatch()` tears the poller down on page teardown. See `SECURITY.md` §Framing.

### 23.1 Decision Flow

On page load, `src/app/index.ts` reads `installMode` + `firstRunComplete` from `GET /api/config` and the per-user prompt flags from the settings store (`SettingsService.loadGlobal()`), then evaluates:

```
installMode is service AND serviceFirstRunSeen is false AND bookmarkDismissedGlobally is false?
    → show the bookmark reminder card in its SERVICE wording (section 23.3)
config.firstRunComplete is false (local instance)?
    → show WelcomeModal (section 23.2)
bookmarkGate.shouldShowBookmark: not globally dismissed AND this port not yet acknowledged?
    → show the bookmark reminder card (section 23.5)
else
    → nothing, proceed to home page
```

Only the WelcomeModal is a modal. The reminder card is in-flow at the top of the page container and never blocks the app (item 113, 2026-09-06).

**In a container** (`runtime.docker === true`) neither the WelcomeModal nor the Linux "update the system-wide install?" offer ever opens. `src/app/client/containerGate.ts` decides both (`showsWelcomeWizard`, `offersSystemWideUpdate`) and answers false for `docker: true` explicitly, rather than relying on the read-time `firstRunComplete: true` overlay (§26.5) to keep the wizard quiet.

### 23.2 WelcomeModal

Shown on the first page load of a local-mode (non-service) instance. Lets the user choose their install mode:

- **Just for me (local)** — runs as a user-session process, starts when the user launches the app
- **Install as a service** — triggers service installation (section 19.1 on Windows, 19.5 on Linux)

On dismissal, `firstRunComplete = true` is persisted to `config.json` server-side. This survives port shifts and browser clears because it is stored on the server, not in localStorage.

### 23.3 Service first-run reminder

Shown on the first page load of a service-mode instance (after the service has been installed). It is the same `BookmarkReminder` card as §23.5 in its service wording — "ws-scrcpy-web is running as a service and starts with your computer. this page lives at <url> — bookmark it." — so the user learns two things: the service runs at boot, so this URL stays valid across reboots, and the current port is the one to bookmark.

**got it** persists `serviceFirstRunSeen = true` and `bookmarkDismissedForPort = <port>`; **never again** persists `bookmarkDismissedGlobally = true` as well; **×** persists nothing. All go to the per-user settings store (via `SettingsService.patchGlobal` → `SettingsApi`), not `config.json` — see §23.4. A user who has already said "never again" does not see the service wording either.

Until 2026-09-06 (item 113) this was a separate, blocking `ServiceFirstRunModal` gated on `serviceFirstRunSeen` alone: it ignored the global dismissal and returned on every load until its checkbox was ticked, which is how qa-harness Arc 1b found the service instance wedged behind a bare `dialog.modal`.

### 23.4 Persistence: config.json vs the per-user settings store

None of these flags live in browser `localStorage` (unreliable on the Linux AppImage, which can treat each launch as a different origin). As of the SQLite settings migration (PR #429), they split across two server-side homes:

| Field | Default | Home | Set by |
|-------|---------|------|--------|
| `firstRunComplete` | `false` | `config.json` (boot field) | WelcomeModal dismissal |
| `serviceFirstRunSeen` | `false` | per-user settings store | reminder card (service wording) "got it" / "never again" |
| `bookmarkDismissedForPort` | `null` | per-user settings store | reminder card "got it" (stamps the current port) |
| `bookmarkDismissedGlobally` | `false` | per-user settings store | reminder card "never again" (after a confirmation) |

`firstRunComplete` stays in `config.json` because the launcher reads it at boot, before the Node server (and the database) is up. The three prompt-dismissal flags are per-user UI state, so they moved onto the per-user SQLite settings store via `SettingsApi` — read with `SettingsService.loadGlobal()`, written with `patchGlobal`, served off `/api/settings` rather than the `/api/config` envelope. All other browser UI preferences (theme, file-browser icon size, network-scan subnets, per-device video/stream + audio) live in that same per-user store (`wsscrcpy.db`, served via `SettingsApi`) as of the Phase 3 frontend migration — `localStorage` is no longer used for any of them. The per-device ones are keyed by the device's `ro.serialno`, not the adb transport, since M11 (§16.1).

The **Settings** modal's reset control — **"reset all my settings"** — now calls `SettingsService.reset()` (clearing the caller's entire `user_settings` + device labels + per-device settings, i.e. all of the prompt flags above plus theme/icon/subnets/audio/video) and also PATCHes `firstRunComplete = false` on `/api/config`, then reloads to re-trigger the first-run flow.

### 23.5 Bookmark reminder card

`BookmarkReminder` (`src/app/client/BookmarkReminder.ts`, styles in `src/style/bookmark-reminder.css`) is shown when the port the browser is on has not been acknowledged — `bookmarkGate.shouldShowBookmark`: a global dismissal wins outright, otherwise a per-port dismissal suppresses only the matching port, so a port change (service install, auto-shift, a manual change in Settings) brings it back. It is a `div.bookmark-reminder[role=status][data-kind=bookmark|service]` inserted at the top of `.page-container`: in-flow, no backdrop, no click capture. The URL it shows is the address this browser reached the app on (`sameOriginBase`, item 112), never the serving machine's loopback.

Three ways out, each one click: **got it** → `bookmarkDismissedForPort = <port>`; **never again** → the shared `ConfirmModal` ("you won't see this bookmark helper again, even when the port changes"), then `bookmarkDismissedGlobally = true`; **×** → gone for this page view only. Construction issues no PATCH (bug #35: an eager per-port stamp used to clobber "reset welcome and bookmark prompts").

History: v0.1.10's `PortChangeModal` was a `<dialog>` opened with `showModal()` that returned on every page load until its "don't show again" box was ticked. qa-harness Arc 1b (2026-09-06) found it — and its service-instance sibling — wedging the UI; the card replaced both (item 113). The WelcomeModal is now the only first-run prompt that blocks.

### 23.6 Key Files

| File | Purpose |
|------|---------|
| `src/app/index.ts` (`maybeShowWelcomeModal`) | Decision flow: which prompt on which instance |
| `src/app/client/bookmarkGate.ts` | Pure gate: global dismissal beats per-port dismissal beats show |
| `src/app/client/WelcomeModal.ts` | First-run mode selection modal |
| `src/app/client/BookmarkReminder.ts` | The reminder card (port and service wordings) |
| `src/app/client/settings/tabs/ServerTab.ts` | The "reset all my settings" control, which also clears the prompt flags (Settings → Server; moved out of `SettingsModal.ts`); since 0.5.9 the Application card's **restart server** (`restartConfirmMessage`, which names unsaved changes; the overlay; `waitForServerRestart`, which reloads only once the server refuses the page's token, i.e. a NEW process answers, via `probeStaleToken`) |
| `src/server/api/ServerRestartApi.ts` / `src/server/api/restartRequest.ts` | `POST /api/server/restart` (0.5.9): an ordinary `requireOperator` route that answers, then `scheduleRestart` writes the `.restart` marker, closes the streams with 1001 and exits 75, the path a port change takes. Offered under a service and in a container too, since both supervisors restart on 75 |

---

## 24. Access Control & Request Gating

ws-scrcpy-web serves an API + WebSocket surface that is **unauthenticated by default**: anyone who can reach the port can drive connected devices. An **opt-in login subsystem has shipped** (smoke Module 18 — users, roles, sessions, `AuthGate`); while `authEnabled` is false the app runs in *open mode* and every request resolves to the implicit admin.

**Open mode trusts the entire LAN for the DEVICE surface, and `authEnabled` is that boundary.** The layers below stop a *cross-site* page and a *rebound DNS name* from reaching the API. They do not stop a direct client on the network: `server.listen(port)` binds all interfaces, `isHostAllowed` accepts any IP literal, the Origin match is skipped when the header is absent (which a non-browser client controls), and in open mode `requireAdmin` resolves to the implicit admin. A LAN client can therefore fetch `/`, collect the per-instance token from the response, and drive devices. Turn login on to have a real boundary; the embed-consent endpoints are additionally loopback-gated for exactly this reason (§Framing in `SECURITY.md`).

### 24.0 Proof of operator on the admin API (item 81)

The **admin** surface is no longer covered by that paragraph. `src/server/auth/requireOperator.ts` wraps `requireAdmin` with a pre-check that the caller *is the operator*, and nine handlers call it instead: `UsersApi`, `ConfigApi` (PATCH only), `ServiceApi`, `DependencyApi`, `UpdatesApi`, `AuthApi` (enable/disable), `SettingsBatchApi`, `TlsApi` (every write; its two reads stay `requireAdmin`, §28), and `ServerRestartApi` (0.5.9).

```ts
if (!isLoopback(req.socket?.remoteAddress ?? '')) {
    const proven = isAuthEnabled(db) ? hasAuthenticatedUser(req) : allowRemoteAdmin();
    if (!proven) return 403 { error: 'admin actions are limited to this machine' };
}
return requireAdmin(req, res);
```

**That ternary is load-bearing and must not become `hasAuthenticatedUser(req) || allowRemoteAdmin()`.** The two read as equivalent and are not: with `||`, a `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1` left set from an earlier container run would open a route *around the login* once sign-in was enabled. The ternary means the opt-out is never even consulted in locked mode. A test pins it; `ServerShutdownApi`'s clause guards on `!isAuthEnabled(...)` for the same reason.

**Fails closed:** a request with no socket is not loopback.

**Why not plain loopback-gating.** It was tried and walked back. **In a container nobody is ever on loopback** — the browser arrives via the Docker gateway — so a blanket guard leaves a Docker user with no admin, no way to press an opt-in button (loopback-gated too) and no way to enable sign-in (`POST /api/auth/enable` is itself gated). That is a bootstrap deadlock, and CI's row 20.6 exists because it already happened once (`ServerShutdownApi.ts`).

**Two routes are deliberately outside the guard:**

- **`GET /api/config` is never gated.** It is the launcher's readiness probe, the Docker image's `HEALTHCHECK` and the test harness's ready path. Gating it breaks all three at once, and it discloses nothing sensitive. Only the PATCH branch is guarded.
- **`ServerShutdownApi` keeps its own ladder** rather than adopting `requireOperator`, because its off-box branch must stay token-first (403) then session (401) for the cookieless tray helper. It gained one clause: in **open** mode an off-box caller now also needs the opt-out. Its sibling `POST /api/server/restart` (0.5.9) has no cookieless caller, so it is an ordinary admin route: token, AuthGate, then `requireOperator`.

**The opt-out.** `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1` (exact string `'1'` — a loose truthiness check would admit `''` or `'false'`) or `allowRemoteAdmin: true` in `config.json`. The env var is first-class and checked first: a container has nobody at a loopback browser, so it is the way into a container's admin routes, including the one-time setup of sign-in (`SECURITY.md` § Containers). There is no `docker exec` route: the image has no `curl` or `wget`, every `/api` call needs the per-launch token, and `POST /api/auth/enable` refuses until an admin with a password exists. The config key is what Settings → Users saves (0.5.5, below) and what the home page banner's confirmation modal writes, and both routes are themselves operator-gated, so the switch cannot be thrown from off-box.

**`runtime.adminScope` and `runtime.callerIsLocal` on `GET /api/config`.** Two fields, not one: `adminScope` (`'local' | 'remote' | 'authenticated'`) is the **policy in force**, `callerIsLocal` is whether **this** request can act under it. The client needs both — a `local` policy shows buttons to a loopback caller and instructions to everyone else. Both are optional on the wire, so an older server reads as "no opinion" and the banner stays hidden rather than claiming a posture it cannot verify.

**The banner is informational to everyone, actionable only from loopback.** In open mode there is no auth, so a card with a working "enable" button would render for an attacker too — a switch that turns off the lock, mounted on the outside of the door. It leads with **Set up sign-in** (recommended); **Allow remote admin without sign-in** sits second behind a red confirmation whose every dismissal path resolves *no*. **Under the `remote` policy the banner renders nothing** (0.5.5): until then it showed "Remote admin is enabled without sign-in." with no button and no way to dismiss it, and nothing in the app could turn the opt-out off.

**Settings → Users owns the opt-out since 0.5.5.** Its card carries a **remote admin without sign-in** checkbox, with the warning the banner used to show as the note under it: `any device that can reach this server can administer it. set up sign-in, or uncheck this, to close it.` in the warning tone while checked, `admin actions are limited to this machine unless sign-in is set up.` while not. It is a **staged** setting, `allowRemoteAdmin` (`src/common/remoteAdmin.ts`): checking it raises the same `RemoteAdminWarningModal` first and stages only on its explicit accept (its `choose()` tells **Set up sign-in instead**, which opens the manage-users dialog over Settings, apart from a dismissal, which does nothing), unchecking asks nothing, the review lists `Remote admin without sign-in: off → on`, and Save applies it through the batch (§27.4, §27.7). The item is fed the `/api/config` envelope by the dialog (`applyUsersConfig`) and stays hidden until it arrives. Three more states: **forced** — `runtime.remoteAdminForced` (`remoteAdminForcedByEnv()`, true while `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1`) shows the box checked and disabled with `forced on by WS_SCRCPY_ALLOW_REMOTE_ADMIN=1 on the server; remove the variable to turn it off.`, and the batch refuses an attempt to turn it off with 409 and that sentence, as `PATCH /api/config` does (same status, same copy, field `allowRemoteAdmin`); **sign-in on** — the box stays visible and editable with `ignored while sign-in is on; it applies again if sign-in is turned off.`, so a stored `true` can be cleared before it comes back into force; **unreachable** — an off-box caller under the `local` policy sees the box disabled, since Save would only be refused. A device on another machine that is admin **only because of** the opt-out (`adminScope` `remote`, `callerIsLocal` false) is told under the box, and on the review screen through the field's `warning` (`StagedField.warning`), `you are on another device: saving this ends your admin access from here.`; such a save first tells the page's pollers to stop (`announceAdminAccessLost`, below), BEFORE the batch goes out, then the dialog re-reads `/api/config` and, if `adminApiReachable` now says no, opens Settings again on Users, held back as below (`reopenIfAdminLost`). The transition makes no refused request at all; e2e 18.13 asserts it over every poller's next tick.

**Where the admin API will not answer this page, the dialog holds back every admin control** (0.5.5), so nothing can be clicked into a 403, and each affected tab says why once, muted: `admin changes are limited to the machine running the server.` (`ADMIN_UNREACHABLE_NOTE`). Since 0.5.8 the Users and Server tabs match the tabs that are replaced outright. Users shows the note and nothing else: **manage users**, the login toggle and the remote-admin item are hidden, and stay disabled underneath (`UsersTab.ts`'s `holdBack`, from `applyUsersConfig` when the envelope says so and from `applyUsersAdminUnreachable` on a later refusal; the remote-admin item stays hidden if the envelope arrives after the refusal). Server keeps its **Settings** card as it is (reset, and change password and log out when sign-in is on) and hides its **Ports** and **Application** cards, headings and all, in favor of one untitled card under Settings holding only the note (`addUntitledCard` in `settingsLayout.ts`, built hidden and shown by `applyServerAdminUnreachable`); both ports, **restart server** and **stop server & exit** stay disabled inside the hidden cards, and reset leaves out its first-run half (a `PATCH /api/config`). The dialog calls the Server tab's appliers in varying orders (the post-probe block holds it back before `applyServerHostMode`, `onAdminRefused` after it, and a service status can arrive after either), so the hold is sticky: `applyHostMode` no longer shows the Ports card once it has run, `applyContainerMode` only hides, and `applyServiceStatus` reveals rows inside the Application card but never the card. Until 0.5.8 both tabs left their admin controls on screen, disabled, under the note. Embedding makes no read and shows the note where the list would be, with no add row, as the same muted `p.settings-status` (`buildRefusedNote`; a label-only row until 0.5.8); Updates, Service, Dependencies and Local HTTPS are replaced by the note (`buildAdminUnreachableSection`, the way a container replaces them). This is the rule item 81 already applied to the reads, and covers an off-box visitor in open mode under `local` as well as a device that has just turned remote admin off. **Embedding's list is read only on the machine itself** whatever the policy, since `/api/embed-origins` answers only a local admin (`requireLocalAdmin`); off it, the tab shows the same note.

**The pollers stop on a refusal, and before one** (`src/app/client/adminAccess.ts`). The home page's dependency badge and first-run banner (15 s, `/api/dependencies`), the update pill (30 s, `/api/updates/status`) and Settings → Dependencies' panel (15 s) each stop for good on a 403 from their own read, with no retry loop; the pill shows nothing then, never an error pill, and the panel's table says `ADMIN_UNREACHABLE_NOTE`. Each also stops on the `ws-admin-access-lost` window event (`announceAdminAccessLost`), which Settings raises before a save that ends this page's access and again once the re-read confirms it. A second event goes the other way for the home page's banner (0.5.9): once a save has applied the remote-admin setting (`res.applied` includes it, a partial batch too), Settings raises `ws-remote-admin-changed` (`REMOTE_ADMIN_CHANGED_EVENT`, `announceRemoteAdminChanged`), and `AdminScopeBanner` re-reads `/api/config` at once instead of waiting for its 30 s re-check, so turning the opt-out on hides the banner and turning it off brings it back unless it was dismissed. A sequence counter drops a read that finishes after a newer one. None starts where the page already knows the admin API will not answer it (the badge and banner since item 81, the pill since 0.5.5), and the embed-request watch (5 s, `/api/embed-request`, a local-admin route) starts only on the machine itself (`runtime.callerIsLocal`) and stops on a 403. A page reload decides afresh.

**A read refused after the dialog opened is told apart by its body, not its status** (0.5.6, `refusalFromBody` / `adminRefusal` in `src/app/client/adminGate.ts`). `adminReachable` fails open when the runtime probe itself fails, so a tab can still meet a 403 on its own read, and a 403 means three different things here. `{"error":"admin actions are limited to this machine"}` (`OPERATOR_REFUSAL_ERROR`, `src/common/remoteAdmin.ts`, the one string `requireOperator` and `ServerShutdownApi` send) is **operator**: every admin call from this page will be refused the same way, so the tab shows `ADMIN_UNREACHABLE_NOTE` with no retry and calls `TabContext.onAdminRefused`, and the dialog does once what the post-probe block does when it knows from the start (`SettingsModal.onAdminRefused`: hold back Server, Users and Embedding, stop the Dependencies panel's poll before its body goes, replace the four admin-only tabs, `announceAdminAccessLost`). A bare `{"error":"forbidden"}` is `requireAdmin`'s **role** refusal, a signed-in user who is not an admin: that tab alone says `ADMIN_ONLY_NOTE`, `only an admin can change these settings.` (`buildRefusedNote`, hook `data-admin-only-note`), with no retry. Anything else is not a refusal and keeps its **retry** with `couldn't reach server`, above all the request gate's stale-token `{"error":"forbidden","reason":"missing or invalid token"}` (`isStaleTokenRefusal`), which says the server process changed under the page, not that the page may not ask. Updates, Service and Local HTTPS classify this way; Embedding's `/api/embed-origins`, which answers only a local admin, shows `ADMIN_ONLY_NOTE` for a role refusal, the unreachable note in the list (add row hidden) for any other non-stale 403, and keeps `could not read the list — see server logs.` for a stale token, and never escalates to the dialog, since that route is stricter than the operator gate. Local HTTPS's own `/api/tls/state` read takes the same path (`fetchTlsState` throws `TlsStateReadError` carrying the refusal): a failed read shows `couldn't reach server` with a retry (`data-local-https-retry`) that rebuilds the panel, and is never built as "no certificate" any more. Smoke 21.14.

**`adminApiReachable()` (`src/app/client/adminGate.ts`) is a second, independent predicate.** Every admin handler gates at the top of `handle`, so the GETs are gated too — without it a flagless container would 403-spam every poll interval on a completely healthy app. It composes with `canSeeSection`: *permitted* and *reachable* are different questions, and a signed-in admin reaching a container without the opt-out passes the first and fails the second. This is finding 9.6's argument extended from `role` to `adminScope`.

Against cross-network and cross-site attackers the server applies four layers, the first three evaluated in order in `src/server/security/requestGate.ts`:

1. **Host allowlist (DNS-rebinding defense)** — `originGuard.isHostAllowed`. The `Host` header's hostname must be `localhost`, an IP literal (e.g. `192.168.1.5`, `[::1]`), or an operator-configured `allowedHosts` entry. A bare domain name is rejected, because DNS-rebinding attacks require a domain the attacker can re-point at a loopback/LAN address. This check is **universal** — it applies even to document / static-asset requests, so a rebound page never loads.
2. **Origin match (CSRF defense)** — `originGuard.isRequestAllowed`. For the sensitive surface (`/api/*` and any state-changing method), a present `Origin` header must equal the request's own origin (`http(s)://<host>`). A *missing* Origin is allowed here (non-browser clients and top-level navigations omit it); the token layer closes that gap.
3. **Per-instance token** — `instanceToken.ts`. A 256-bit random token is minted once per server launch and handed to the browser as an `HttpOnly` cookie when it loads a document. A page that outlives its server process, as every Settings page does across a service hand-off, is therefore refused until it reloads (§19.4). The device list's websocket cannot tell that refusal from a server that is down (a refused handshake reaches the page as a 1006 close), so before each 2 s retry it asks `GET /api/auth/me` (token-gated, with a 5 s timeout so a hung server cannot stall the loop): the stale-token 403 there stops the retry loop and reloads the page for the new token (`staleTokenReload.ts`), unless a service-install hand-off is in progress (`isInstallHandoffInProgress`, `installHandoffPoll.ts`, #983): then the loop keeps retrying and leaves the reload to the hand-off (§19.4), and once that poll times out or is stopped the next stale probe reloads as usual. The reload is remembered in `sessionStorage` until the page reaches the server again (a message on the socket, or the probe answering 200). A stale token while that mark is under 60 s old means the reload did not help, so the loop stops and a notice with a **reload** button says so instead of reloading again; a second restart after a reload that worked clears the mark first and reloads as normal. The server logs the first refused handshake per remote address and reason, then at most one line a minute carrying the count it left out (`rejectionLogLimiter.ts`, item 174; before 0.5.1 such a tab logged ~25 lines a minute for as long as it stayed open). The address is the socket's peer, so behind a reverse proxy every client shares the proxy's: one stale tab's minute can then hold back another client's first line. That is accepted, because the summary line still counts every refusal it left out. It is `SameSite=Strict` unless an embedder is allow-listed, in which case `cookiePolicy.ts` relaxes it — and the login session cookie with it — to `SameSite=None; Secure; Partitioned`, because a browser sends neither `Strict` nor `Lax` on a request a cross-site iframe makes, the WebSocket handshake included. Before that, `/embed.html` could not authenticate in any deployment where the embedder was a different site: the page rendered and the socket closed 1006 (#641), or 4401 in locked mode. `Secure` is mandatory with `None`, so the relaxation is also gated on the request being https from the browser's point of view — `forwardedProto.ts` reads `X-Forwarded-Proto`, but only from a loopback peer, since the header is otherwise client-controlled. SameSite was never the CSRF layer here; layer 2 is, and it is unchanged. Every `/api/*` call and every WebSocket upgrade must present it, compared in constant time, with five exceptions (`requiresToken`). Three are process-to-process and loopback-only: the launcher's `GET /api/config` discovery probe; the sibling guard's `GET /api/whoami` identity probe (`siblingInstance.ts`), which a second instance of the app sends with no cookie and, in locked mode, no session -- so it is also exempt from `AuthGate`, and its handler refuses any caller that is not on loopback; and the tray helper's `POST /api/server/shutdown` quit. The fourth, `GET /api/tls/ca-root` (since 2026-09-27), is the one that reaches off-box, deliberately: a device installing the local CA -- a phone following a link, `curl` from another machine -- has never loaded the page. It returns a public certificate, never a key, and it does not bypass sign-in: in locked mode `AuthGate` answers a caller with no session **401** before `TlsApi` runs, and `TlsApi`'s admin gate (§28) answers a signed-in non-admin **403**. The fifth, `GET /api/updates/status` (D15, user decision 2026-09-29), also reaches off-box: an in-app update replaces the server process, so the page that clicked "apply" holds a dead token, and every build before the D15 client fix reloads only on a 200 carrying a new `currentVersion`. `UpdatesApi` answers a caller **without** a valid token with `{ currentVersion }` and nothing else (`versionOnlyStatus`), before the operator gate; a caller with the token gets the full status as before. What it discloses is the running version. `AuthGate` and the Origin check still apply. Read that as the `/api` prefix, not as an inventory of the whole surface: `/embed-request` and `/embed-request/{id}/cancel` sit **outside** `/api` deliberately, so an app that wants to ask for embed permission can do so without first holding a token — and they are loopback-only precisely because they are ungated. A non-browser LAN client that never loaded the page has no token and is refused.
   **It is not an authenticator.** `shouldSetTokenCookie` returns true for any GET/HEAD of an extensionless non-`/api` path, and the cookie is attached with no authentication at all, so anything that can fetch `/` can have one. It raises the cost of a *blind* cross-site or rebinding attack; it does not identify a caller. Only `authEnabled` does that.
4. **Framing policy (clickjacking)** — `security/frameGuard.ts`. Every response carries `X-Frame-Options: SAMEORIGIN` and, when `frameAncestors` is configured, a matching CSP `frame-ancestors` header. Cross-origin framing is **refused by default**; an operator opts in per origin, by editing `config.json`, by approving a consent prompt raised by the embedding app (`embedRequests.ts`, `EmbedRequestApi.ts`), or by pre-approving it in Settings → Embedding, which stages it and writes it on Save (`frameAncestorsAdd`, §27.4 and §27.7). All three end in the same `frameAncestors` list. See `SECURITY.md` §Framing.

### 24.1 `allowedHosts` — serving on a domain / behind a reverse proxy

By default only `localhost` + IP literals pass layer 1, so terminating TLS at a reverse proxy and serving on a domain name (`https://devices.example.com`) is blocked. Rather than weaken the default, add the domain(s) to the server-only `allowedHosts` array in `config.json`:

```json
{
  "webPort": 8000,
  "allowedHosts": ["devices.example.com"]
}
```

- `allowedHosts` is read **once at boot** (`Config.allowedHosts` → `originGuard.setAllowedHosts`) and is **server-only**: it is deliberately absent from `AppConfig`, so it can never be read or changed through the frontend-facing `GET` / `PATCH /api/config` surface. Entries are trimmed, lowercased, and matched against the `Host` hostname (port stripped).
- The reverse proxy **must forward the original `Host` header** (the domain), not rewrite it to the upstream `localhost` — otherwise layer 2's Origin match fails (browser `Origin: https://devices.example.com` vs upstream `Host: localhost`).
- Only list domains you control. Every entry widens the rebinding surface by exactly that name, so keep the list tight; leave it empty (the default) for local/LAN-only use.

### 24.2 Key Files

| File | Purpose |
|------|---------|
| `src/server/security/originGuard.ts` | Host allowlist (`isHostAllowed`, `setAllowedHosts`) + Origin match (`isRequestAllowed`) |
| `src/server/security/requestGate.ts` | Composes the Host/Origin/token layers for HTTP (`evaluateHttpRequest`) and WS (`evaluateWsConnection`) |
| `src/server/security/frameGuard.ts` | `securityHeaders()` + the CSP `frame-ancestors` list (`setFrameAncestors`) — layer 4 |
| `src/server/security/embedRequests.ts` | Pending embed-consent request store (one at a time, five-minute expiry) |
| `src/server/api/EmbedRequestApi.ts` | `/embed-request` ask + `/api/embed-request/decision` grant; both loopback-gated |
| `src/server/auth/authState.ts` | `authEnabled` — the actual authentication boundary — plus the gate's allow-list |
| `src/server/auth/requireOperator.ts` | Proof of operator (`requireOperator`), the opt-out (`allowRemoteAdmin`), and the wire fields (`resolveAdminScope`, `callerIsLocal`) — §24.0 |
| `src/app/client/AdminScopeBanner.ts` | The posture card: informational everywhere, actionable only from loopback (off-box it offers only **Dismiss**); re-reads at once on `REMOTE_ADMIN_CHANGED_EVENT` (0.5.9) |
| `src/app/client/adminGate.ts` | `canSeeSection` (may this ROLE) + `adminApiReachable` (will the API answer THIS caller), and since 0.5.6 `refusalFromBody` / `adminRefusal` (which refusal a 403 body is) with `ADMIN_ONLY_NOTE` |
| `src/server/security/instanceToken.ts` | Per-launch token mint, cookie build, constant-time validation; the five exemptions (`requiresToken`): three process probes (`/api/config`, which answers every machine and holds no secrets; `/api/whoami`, this machine only; the tray's shutdown, which asks an off-box caller for the token anyway), the off-box CA download, and the off-box `GET /api/updates/status`, which answers a tokenless caller with the running version only (D15) |
| `src/server/security/cookiePolicy.ts` | `cookieSameSiteAttrs()` — the shared SameSite/Secure/Partitioned decision for both cookies; relaxes only under a framing opt-in |
| `src/server/security/forwardedProto.ts` | `isRequestSecure()` — the browser's scheme, trusting `X-Forwarded-Proto` from a loopback peer only |
| `src/server/security/loopback.ts` | `isLoopback()` -- the "this machine only" check behind every ungated surface |
| `src/server/api/WhoamiApi.ts` | `GET /api/whoami` sibling identity probe: token- and auth-exempt, loopback-only |
| `src/server/siblingInstance.ts` | Asks whoami + config of a busy port before `reconcileWebPort.ts` persists an auto-shift |
| `src/server/reconcileWebPort.ts` | Settles the port the first listener binds before HttpServer starts: the `WS_SCRCPY_WEB_PORT` override, the auto-shift off a busy port, and the HTTPS-collision warning |
| `src/server/Config.ts` | Reads + sanitizes `allowedHosts` from config.json (`sanitizeAllowedHosts`, `Config.allowedHosts`) |
| `src/server/index.ts` | Applies `allowedHosts` at boot via `setAllowedHosts(config.allowedHosts)` |

---

## 25. Why the Screen Is Black

Six separate mechanisms produce "the stream connected but I see a black
rectangle", and they need entirely different responses. Issue #498 spent
several days moving between them, so each is recorded here with the
measurement that identified it. Issue #703 added two more (25.9, 25.10), both
found on redroid. 25.10 is nowhere near the video path. 25.11 is the black
screen a NEXT viewer sees when a closed session is still holding the device.

All figures below come from a Pixel 10a (Android 17, Exynos) with the stream
instrumented at both the WebSocket and the `VideoDecoder`.

### 25.1 The device is locked — not our bug, and by far the most common

**Android does not permit screen capture while the keyguard is up.** It hands
scrcpy a black surface. This is not scrcpy-specific and not something an app
can opt out of: the device's own `screencap` returns black under the same
conditions, with `isKeyguardShowing=true` and `mScreenOnFully=true`.

Measured across an unlock, with the stream running throughout:

```
locked     15 fps    13 bytes/frame
UNLOCK     15 fps    47,078 bytes/frame
unlocked   15 fps    30-50 KB/frame
```

The frame rate never dips. The decode path is entirely healthy; it is
faithfully painting black frames because black is what arrived.

**Consequences worth internalizing:**

- A locked phone is indistinguishable from a broken stream by looking at the
  picture. Only the device can tell you which it is.
- A phone that auto-locks mid-session produces "it worked for twenty minutes
  then stopped", which reads like a leak or a timeout and is neither.
- **Any codec comparison run against a phone that may be locked is worthless.**
  Issue #498 produced an elaborate per-codec pass/fail matrix that turned out
  to be tracking lock state, not codecs.

Handled by `StreamClientScrcpy.refreshLockedNotice()` → `deviceScreenState.ts`,
which asks the device and shows a banner over the video.

### 25.2 Keyframes are scarce, and missing one is fatal

`WebCodecsPlayer.pushVideoFrame` refuses to decode until it has seen a
keyframe, which is correct — delta frames reference frames the decoder never
received. The trap is that keyframes are far rarer than the configured i-frame
interval implies. Over ~24s each:

| codec | frames | keyframes |
|-------|--------|-----------|
| h264  | 307    | 1         |
| h265  | 706    | 2         |
| av1   | 720    | 2         |
| vp9   | 718    | 2         |

A 2-second interval implies roughly twelve. **This is not a VP8/VP9 trait** —
an earlier version of this section said it was, and that was wrong.

So a session that misses its keyframe can wait a long time or forever. The
recovery is `ControlMessage.TYPE_RESET_VIDEO`; the device answers with a fresh
config packet **and** keyframe, measured at +180ms and +188ms respectively.

**It is requested from two places, and both cover a decoder that never
started.** The decode watchdog in the browser (`WebCodecsPlayer`,
`DECODE_WATCHDOG_MS` = 5 s) is armed at **session start**, not only after
`configure()` (finding 8.14), and its `decoder.state !== 'configured'` branch
exists for exactly the no-config case: "video is arriving but the decoder was
never configured". `ScrcpyConnection` asks as well, on the server side, for
the codecs the player configures from a config packet (H.264, H.265 and AV1): at
once when the first media frame arrives with no config packet before it (#1019), and otherwise when no config packet has arrived after
`STALL_AFTER_MS` = 8 s. So for a stream that starts with frames and no config
the server now asks first; the browser's watchdog is the second line. Before
#1019 the server had only the 8 s check, and on a redroid Codec2 device it was
the browser that recovered every stalled session (25.9).

This section used to say the browser watchdog "cannot handle a decoder that
never started" because an unconfigured decoder never trips a watchdog keyed on
decoding. That stopped being true when the arm moved to session start, and
qa-harness's measurements (25.9) show it.

**Asking for a shorter interval does not help.** scrcpy applies
`video_codec_options` after its own `KEY_I_FRAME_INTERVAL` default of 10s, so
the value genuinely reaches `MediaFormat` (verified on the device command
line) — but Android encoders commonly ignore it, because an I-frame is not
necessarily an IDR frame and only IDR frames carry `BUFFER_FLAG_KEY_FRAME`.
Upstream reports the same: Genymobile/scrcpy issues 3260 and 4857.

### 25.3 The browser genuinely cannot decode the codec

The real case the decode watchdog was built for: `configure()` and `decode()`
both succeed and no frame ever comes out. Distinguishable from 25.2 because a
keyframe *was* delivered to the decoder. Firefox on Windows delegates H.264 to
the OS and cannot decode H.265 at all, so this is most often seen there.

### 25.4 A decoder fault

Reported through the `VideoDecoder` error callback. Recovered in place by
`recoverDecoder()` rather than by stopping the player — see §25.5. After three
faults in a row with no picture between them it stops asking the device for
keyframes (§3.7); the console then says `not asking the device for more keyframes`.

### 25.5 Two traps in this area

**Small frames do not mean a broken stream.** They mean the picture is not
changing: a static app, a screensaver, a locked phone. Earlier code treated
this as "quality degradation" and forced a reconnect, which could not help —
the next frame was black too — and interrupted the video every ~30s while
explaining nothing. Its thresholds had been loosened twice (10s → 30s, 25% →
10%) chasing false positives rather than questioning the premise. The signal is
now used only to prompt a lock-state query.

**`stop()` is not a recovery.** It parks the player in `STOPPED`, and
`onVideoFrame` only revives from `PAUSED` — so a single decoder fault used to
kill a session permanently while video kept arriving.

### 25.6 Diagnosing one of these from a report

`First decoded frame` is logged **once per page**, not once per session
(`loggedFrameSize` is never reset by `stop()`). Its absence after a reconnect
proves nothing. Ask instead for:

1. Whether the phone was unlocked *and stayed unlocked* for the whole test.
2. `[WebCodecsPlayer] ...: requesting a fresh keyframe (attempt n/3)` — present
   means the watchdog fired, which separates 25.2/25.3 from 25.1.
3. Average frame size if available. Around 13 bytes means a black surface;
   tens of KB means real content is arriving and the fault is downstream.

**Since beta.131 the app's own log answers most of this without asking.** Every
session ends with a summary, written whether or not anything went wrong —
because a healthy reading is what makes an unhealthy one legible:

```
stream summary after 15005ms: codec=h264 config=1 keyframe=1 frame=10
  total=221.5 kB (first config 2380ms, first keyframe 2389ms, first frame 2451ms)
```

Read it as: `config=0 frame>0` is 25.9 · `config=0 frame=0` with the server
exiting is 25.10 or a capture failure · `config=1 keyframe=0` is 25.2 ·
everything present but no picture puts the fault in the browser, which is 25.3
or 25.4. The line beginning `scrcpy-server effective:` lists every setting
handed to the device, so it can be diffed directly against a working
`scrcpy --verbosity=debug` run on the same hardware — `serializeOptions` alone
cannot be, since it omits anything left at its default.

A second line does the same for a stream with a picture and no sound. It counts
what the device sent, before anything is shed for a slow browser (25.12):

```
audio summary after 15005ms: codec=opus config=1 packets=702
  total=214.6 kB (first config 2391ms, first packet 2402ms)
```

`packets=0` means the device sent no sound; with audio off the line also reads
`codec=disabled`. When packets are counted and nothing is heard, look here:

| Cause | Where it shows |
|---|---|
| The browser rejects the packets | Console: the `[AudioPlayer]` decoder-error lines of 4.2 |
| The device sends only empty packets | Server log: `total` is no more than the config packet's size. Console: one `[AudioPlayer] dropped an empty audio packet` warning |
| AAC or FLAC without a config packet, so the decoder is never configured | Server log: `config=0`. **No console line.** (Opus does not need the packet, and raw audio has none) |
| The browser keeps the `AudioContext` suspended: autoplay rule, or paused again later (4.4) | **No line from the app.** Click, tap or press a key in the page |
| The player could not start (no `AudioDecoder` in this browser, or the worklet did not load) | Console: `[StreamClientScrcpy] Failed to start audio` |
| The browser is too slow and audio is shed (25.12) | Server log: `the browser is not keeping up` |

### 25.7 `TypedEmitter` and Node's reserved `'error'` event

Not a black-screen cause, but it lives in the same failure neighborhood and is
worth knowing before touching either.

`TypedEmitter` presents a DOM `EventTarget` surface (`addEventListener` /
`dispatchEvent`) over Node's `EventEmitter`, and lets callers declare `'error'`
as an ordinary entry in a typed event map. Node disagrees: it **reserves**
`'error'` and throws when it is emitted with no listener attached. So the type
says "ordinary event" while the runtime treats it as a fatal channel.

Two live consequences before this was guarded:

- **`dispatchEvent`** — `Multiplexer` dispatches its socket's error event, and a
  channel's transport is itself a `Multiplexer`, so the event makes two hops and
  the inner one had nothing behind it. A dropped connection filled the console
  with `Unhandled error. (undefined)` on every reconnect attempt. (`undefined`
  because the `events` polyfill formats `er.message`, and a plain `Event` has
  none — that detail is what identifies this rather than something else.)
- **`emit`** — `HostTrackerEvents` used to type `'error'` as a plain `string`
  while **nothing in the codebase listened for it**, so every
  `MessageType.ERROR` from the server threw inside `onSocketMessage` and
  abandoned the rest of the handler. The guard below fixed the throw; the
  event itself has since been **removed** (the server sends that message only
  for "unsupported message", a protocol fault with nothing a user could act
  on), so the condition is logged and no longer emitted.

Both methods now return `false` instead of emitting when `'error'` has no
listener. Attaching a listener restores ordinary delivery, which is how
`AdbkitFilePushStream` → `FilePushHandler` works.

**The server side had the same trap, one library over** (finding 12.7, fixed in
v0.1.30-beta.133). `ws`'s `WebSocketServer`, given an existing `server`, forwards
that server's `'error'` event to itself, and `WebSocketServer.attachToServer`
registered no listener for it. So a listen failure `HttpServer` had already
handled came back as `Uncaught exception: Error: listen EADDRINUSE` and killed
the process: with Local HTTPS on, a busy HTTPS port took the working HTTP
listener down too. A single listener hid it, because `exitIfNothingCanServe()`
exits inside the first handler before ws's forwarder runs. `attachToServer` now
attaches an `'error'` listener that swallows the forwarded event, since
`HttpServer` has already logged it and decided what to do. **Any new emitter
wired to someone else's `server` needs its own `'error'` listener**, whatever
its type map says.

### 25.8 Key Files

| File | Purpose |
|------|---------|
| `src/server/deviceScreenState.ts` | `dumpsys` command + parser for `awake` / `locked` |
| `src/app/googDevice/client/StreamClientScrcpy.ts` | `looksLikeNoPicture`, lock-state query, banner |
| `src/app/player/WebCodecsPlayer.ts` | Keyframe gate, decode watchdog, `recoverDecoder` |
| `src/app/player/webCodecsConfig.ts` | `CONFIGLESS_CODECS`, decode-support probe |
| `src/common/StreamUrlParams.ts` | `buildVideoCodecOptions` and why the interval is not a lever |
| `src/server/StreamDiagnostics.ts` | Server-side frame-path counters; names which of these causes is in play, and counts the audio packets the device sent |
| `src/server/audioCodecFallback.ts` | `chooseAudioCodec` — 25.10; empty encoder list means unknown, not none |
| `src/server/util/closingWatchdog.ts` | `watchForStuckClosing` — 25.11; terminates a stream socket stuck in CLOSING so the device is released |
| `src/server/StreamCongestion.ts` | Sheds video and audio past 4 MiB unsent and resumes at a keyframe — 25.12 |
| `src/server/ScrcpyConnection.ts` | Stall watchdog, the server-side keyframe request (25.9), `scrcpy-server effective:` |

### 25.9 No config packet arrives

Distinct from 25.2, and the distinction is the whole diagnosis: there, config
arrived and a keyframe did not. Here **nothing decodable ever arrives** —
media frames flow, and the stream contains no SPS/PPS and no IDR.

Measured on redroid 13, x86_64 and arm64, `ws-scrcpy-web` against a live
container, scanning NAL types on the WebSocket payload:

```
failing session   NAL[1:10]              SPS=0 PPS=0 IDR=0
healthy session   NAL[1:10 5:1 7:1 8:1]  SPS=1 PPS=1 IDR=1
```

It is **intermittent** — 5 of 8 sessions on x86_64, 6 of 6 on arm64 — which is
why a single clean run proves nothing about it.

**Those counts come from redroid's legacy OMX codec stack, and redroid's stack
depends on the guest KERNEL, not the image.** With `/dev/dma_heap/system` present
(`CONFIG_DMABUF_HEAPS_SYSTEM`, as on stock Ubuntu 24.04's generic kernel), redroid 13
x86_64 runs Codec2 and encodes video with `c2.android.avc.encoder`. Without it,
redroid silently falls back to the 32-bit `OMX.google.*` set (redroid-doc #407 and
#743). The x86_64 guest measured here was the OMX case: see 25.10's encoder list.

**It reproduces on Codec2 too** (qa-harness, 2026-09-25). On redroid 13 x86_64 running
Codec2 with `c2.android.avc.encoder`, the #703 reporter's own encoder, 13 of 24
sessions across three runs on beta.132 stalled, and all 24 recovered. A stalled
session had media frames from about 340 ms and first config only at about 5.3 s.
Smoke row 8.17 is automated on that fixture (qa-harness #95,
`suites/wssw-virtual/playwright/specs/config-recovery.spec.ts`).

**Where the packets went is open.** The server's own packet counter and an
independent NAL scan of the bytes we forward agree: when the counter says
`config=0`, the payload contains none. That rules out mis-flagging in
`FrameReader`, which was the leading suspicion for months. It does not show that
the device sent none, because both look behind the place where our own server
could lose packets up to 0.5.13. It reads 80 bytes of the video socket, then 4 of
the audio socket, and only then puts a `FrameReader` on both. In between the
sockets went on flowing with nobody listening, and node drops what a flowing
socket receives then: whatever came with the 80 bytes or before the reader was
there, so above all the config packet and the keyframe, and the first audio
packets likewise. Shown with real sockets in
`scrcpyConnectionFirstPackets.test.ts`. Now `readExact` leaves its socket paused,
and the next reader resumes it. Whether the stalled sessions above were this loss
stays open until the first bytes of the video socket are recorded on redroid.

Recovered by a `TYPE_RESET_VIDEO` request, which either side can send (25.2).
**The server asks on the first media frame that has no config packet before it**
(#1019: an SM-A515F, whose streams began this way, showed its first picture only
after five to seven seconds). It logs `no config packet yet —
requested a keyframe`, scrcpy-server logs `Video capture reset`, and config
arrives with the keyframe. The request is bounded to 3 attempts, 2 s apart, and
gated twice:

- *No config seen.* A session that has config and is merely starved has a
  working decoder that a reset would throw away.
- *H.264, H.265 or AV1*, by the codec in the stream's own metadata, not the one
  requested: the codecs the player configures from a config packet (3.3). VP8 and
  VP9 are configured without one, so a missing one is no fault and a reset only
  restarts a working encoder. The server's list, `CONFIG_PACKET_CODECS`, is the
  counterpart of the player's `CONFIGLESS_CODECS`; a unit test fails if the two
  disagree.

**The trigger is the frame, not a timer, on purpose.** A reset restarts the
encoder. In a simulation, a timer that asked after 1 s of silence kept
restarting an encoder that needed 2.5 s for its first packet, and its picture
came after 7.5 s. A device that sends nothing at all is asked once the 8 s stall
check runs.

**Before #1019 the browser always sent it on the Codec2 fixture.** Its 5 s decode
watchdog fired before the server's 8 s stall check, then the server's only
trigger; `video-stalled` made `StreamClientScrcpy` send the reset, and config
arrived about 30 ms after scrcpy-server's `Video capture reset`. The watchdog is
still there as the second line. Measured after #721 on the OMX fixture: 8 of 8
healthy on x86_64, 3 of 3 on arm64, with config arriving 1.5-3.0 s after the
request on hardware-accelerated guests.

### 25.10 An audio codec the device cannot encode

The black screen whose cause is not in the video path at all.

scrcpy asks for **Opus** by default. A device with no Opus encoder does not
fall back to silence — `MediaCodec` creation throws
`IllegalArgumentException: Failed to initialize audio/opus, error 0xfffffffe
(NAME_NOT_FOUND)`, the exception escapes scrcpy-server's audio thread, and the
**whole process exits**, taking video with it. Measured on redroid 13 x86_64
running its legacy OMX stack (a guest kernel without `/dev/dma_heap/system`; see
25.9), whose entire audio encoder list is `OMX.google.aac.encoder` and
`OMX.google.flac.encoder`. On a kernel with dma_heap, the same image runs Codec2 and
lists `c2.android.opus.encoder`, so there this case never arises (redroid-doc #402
covers OMX having no Opus):

```
stream summary after <ms>ms: config=0 keyframe=0 frame=0 total=0 B (first config never, first keyframe never, first frame never)
```

scrcpy-server exited 137 before sending any metadata, which is why the line carries no `codec=`.

The SDK gate does not help: it forces audio off below SDK 30, and redroid
reports SDK 33. Handled by `audioCodecFallback.ts`, which reads the device's
advertised encoders and picks one it has. Note an **empty** encoder list means
*unknown*, not *none* — `dumpsys media.player` does not report encoders on
every device, and treating silence as "no audio" would disable working audio
because a diagnostic was quiet.

Worth knowing for reproduction: on 2026-09-23 the arm64 redroid guest **did** have
`c2.android.opus.encoder` and the x86_64 guest did not. That is the guest kernel's
codec stack (Codec2 with `/dev/dma_heap/system`, OMX without it; see 25.9), not the
architecture. This section called it "architecture-specific" until 2026-09-25.

### 25.11 A closed viewer can hold the device: a websocket stuck in CLOSING

Not a black screen, but it presents as one to the NEXT viewer: the device is still
held by a session nobody is watching, so a new stream cannot start. qa-harness saw
it once in about 24 sessions (2026-09-25). A healthy session was closed with the ×,
and the server logged `dropping stream data: websocket is not OPEN (readyState=2)`.
It released the session (`stream summary after 260468ms`) only about 4 minutes
later, when the page navigated away.

**Why it can last that long.** `ScrcpyConnection` is released on the websocket's
`'close'` event (`Mw.onSocketClose`), and `ws` has one CLOSING path with no time
limit. When the peer half-closes TCP (FIN) without sending a close frame, `ws`
enters CLOSING from its socket `'end'` handler and calls `socket.end()`, but it sets
**no** close timer. Every path that starts from `ws.close()`, by contrast, destroys
the socket after `closeTimeout` (30 s). If the peer has also stopped reading, our send
buffer never drains, the close never completes, and `'close'` never fires. Measured
on `ws` 8.21.3 with a raw client:

| peer: stops reading, then | server CLOSING → `'close'` |
|---|---|
| sends a close frame | 30 s (the close timer) |
| sends FIN, no close frame | **never** (still CLOSING at 75 s, 12.7 MB unsent) |

Chromium's own `ws.close()` completes in 1–64 ms, even with the renderer blocked for
40 s, so which browser behavior produced the 4-minute case is **not established**.

**Handled by** `util/closingWatchdog.ts`. It polls the socket every second, and if it
stays CLOSING for more than 5 s it calls `terminate()`. That destroys the socket, `ws`
emits `'close'` (1006) at once, and the normal release runs. It logs `websocket stuck in
CLOSING for <ms>ms (<n> bytes unsent); terminating it …`, so a recurrence names
itself. It polls rather than reacting to traffic, because an idle session (static
screen, audio off) produces no frames that would trigger a check.

### 25.12 A browser that falls behind: shedding instead of buffering

Found while measuring 25.11. `ScrcpyConnection.sendChannel` sent every video and
audio packet without looking at `ws.bufferedAmount`, so a browser that stopped
reading made the server buffer the stream in memory without limit. A raw client
that stopped reading reached about 12.5 MB unsent in 3 s, and it kept growing for
as long as the socket stayed OPEN.

`StreamCongestion` (a pure state machine, called with the socket's current
`bufferedAmount` per packet, and on a timer while congested) now gates video and audio:

| state | video | audio | leaves when |
|---|---|---|---|
| flowing | sent | sent | unsent > **4 MiB** → congested |
| congested | shed | shed | unsent ≤ **1 MiB** → awaiting-keyframe, and one `TYPE_RESET_VIDEO` is sent; if no video is missing, → flowing and nothing is sent |
| awaiting-keyframe | delta frames shed, the keyframe resumes | sent | a keyframe arrives → flowing; unsent > 4 MiB → congested |

Config packets are never shed, because they are tiny and a decoder cannot start
without one. Device messages and session packets never pass through the gate.

**Who notices that the backlog is gone.** Whichever comes first: a video packet, an
audio packet, or a timer that looks every 250 ms. The timer runs only while the state
is congested and the websocket is open, one per session, and is needed because a
device with a still screen and no sound sends no packets.
`ScrcpyConnection.passesCongestion` handles the answer for all three, so a backlog
gives one log line and at most one keyframe request. Up to 0.5.13 only a video packet
led to the request. With sound on, an audio packet often came first, and the picture
stayed frozen until the device sent a keyframe for another reason. With no packets at
all, the page kept the old picture until something moved on the device.

**Why shed rather than pause the device socket.** Pausing pushes the backlog back
into scrcpy-server and delivers it later, so a live mirror would show a picture
seconds or minutes old. Shedding keeps the picture live, at the cost of a visible skip.
Sound below the 4 MiB mark is not shed, so a stall can still deliver seconds of it at
once; the browser drops that surplus about 10 s after the burst (4.3).

**Why resume at a keyframe.** After a gap, the next delta frame refers to frames
the browser never received and decodes as garbage. `TYPE_RESET_VIDEO` is the same
request #703 uses, and it brings a config packet together with the keyframe. With
no control socket the video resumes at the device's own periodic keyframe
(scrcpy's default interval is 10 s).

**What the log says.** `the browser is not keeping up (<n> bytes unsent); shedding
video and audio …` when shedding starts, `backlog drained after <ms>ms (shed <v> video
and <a> audio packets, peak <n> bytes unsent); resuming at the next keyframe` when it
drains (or `; no video was shed` when only sound was), and `video resumed at a
keyframe after <ms>ms (<d> delta frames skipped while waiting)`. These are separate
lines: the `stream summary` line's format is parsed by qa-harness (row 8.15) and is
unchanged.

---

## 26. Container Image (Docker)

The third deployment path beside the Windows MSI and the Linux AppImage (SP4,
shipped 2026-09-03 in #566; design and its amendments in
`docs/specs/2026-06-09-sp4-docker-image-design.md`). The container runs the same
server the desktop builds run, with **no Rust launcher, no tray, no service, no
Velopack** — the things a container's own lifecycle already provides — and
connects to devices over **wireless ADB only**.

### 26.1 What ships, and when

- **Registry:** Docker Hub, `bilbospocketses/ws-scrcpy-web`, mirrored to
  `ghcr.io/bilbospocketses/ws-scrcpy-web`. One build is pushed to both, so a
  single digest resolves identically at either. The deprecated
  `jchapz30/ws-scrcpy-web` path stopped after 0.5.13 (2026-11-04).
- **Tags, from `docker-publish.yml`:** every release pushes an immutable
  `:X.Y.Z[-beta.N]`. A beta release also moves **`:beta`**; a stable release also
  moves **`:stable`** and **`:latest`**. The rule is `version.includes('-beta')`, the
  same test `package-linux.mjs` uses for the AppImage channel, and it is unit-tested
  in the negative direction: a beta must never become `:latest`. Smoke row 20.8
  asserts the channel rule against the live Hub (`container-publish.spec.ts`).
- **Trigger:** the `v*` **tag push** — not `release: published`. `release.yml` publishes
  the GitHub Release with the default `GITHUB_TOKEN`, and GitHub never triggers other
  workflows from events that token creates; the tag itself is pushed by the
  auto-release bot's App token, whose events do. A separate workflow, deliberately: a
  Docker failure never blocks an installer release or vice versa.
- **Scout gate:** the image is first built into the runner's engine under a tag that
  is never pushed, and `docker/scout-action` runs `cves` on it with
  `only-severities: critical,high`, `only-fixed: true`, `exit-code: true`. A fixable
  critical or high CVE fails the publish before anything is pushed; unfixed
  advisories are reported, not gated on. The Hub repository has Scout analysis on,
  so already-published images are re-evaluated as advisories land.
- **Platform:** `linux/amd64` only today. `arm64` was narrowed out by ruling
  (amendment §16.1) — adb is fetched at runtime from a URL that is not
  arch-resolved, so an arm64 image would boot and then fail its first-run hydrate.

### 26.2 Image architecture

Two stages on **one pinned base**, `node:24-trixie-slim` **by digest** (a tag moves,
and a base that moves under a digest-pinned qa-harness run makes a failure
ambiguous between an app regression and a base change).

⚠️ **The digest pins the base LAYER, not the package versions in the published image.** The runtime
stage applies Debian security updates at build time (below), so two builds of the same commit on
different days can contain different package versions. That is a deliberate trade, and the alternative
was worse: a pinned base also freezes whatever CVEs its packages had the day it was built, and the Scout
gate fails the publish on any *fixable* critical/high — which is what blocked beta.123's container
publish entirely. Consumers are unaffected in practice because they pin the **published image** by digest
(qa-harness's `wssw-linux.lock` holds `bilbospocketses/ws-scrcpy-web@sha256:…`), so what they run is fixed
once published; the variability lives only between builds.

- **Trixie, not bookworm** — a correction to the design's locked decision. Debian 12's
  glibc 2.36 cannot load `velopack`'s native addon (`GLIBC_2.39' not found`), and
  `src/server/index.ts` imports `VelopackApp` unconditionally, so a bookworm image
  builds, starts, and exits 1 instantly. Debian 13 has glibc 2.41. glibc rather than
  musl for the same reason as the AppImage: the node-pty prebuilt matrix is
  glibc-only (§18).
- **Stage `build`:** `npm ci` → `npm run build` → the seed staging scripts
  (`stage-seed-node-pty.mjs`, `stage-seed-scrcpy-server.mjs`) → `fetch-tini.mjs`, which
  downloads the pinned static `tini` and verifies its SHA256. Dev dependencies stay
  in this stage.
- **Stage `runtime`:** Debian security updates (`apt-get update && apt-get upgrade`, apt lists not
  shipped) → `dist/`, production `node_modules`, the seed tree, `start.sh`,
  `docker/entrypoint.sh` and the vendored `tini`. `setpriv` (util-linux) is
  **asserted at build time** — `RUN test -x /usr/bin/setpriv || exit 1` — so a base
  that ever drops it fails the build rather than silently running the app as root.
  The security-update step exists because bumping the base digest does **not** substitute for it:
  measured 2026-09-12, the newest `node:24-trixie-slim` still shipped every vulnerable version Scout
  named (`libc6 …u3`, `pcre2 …u1`, `sqlite3 …u1`, `perl-base 5.40.1-6`) because upstream had not
  rebuilt. Deliberately not `cmd`-style package pinning either — the fixed versions move, and a pinned
  list goes stale into a failing gate.
- **Node is the image's own interpreter.** `/app/seed/node/node` is a symlink to
  `/usr/local/bin/node`: arch- and ABI-correct by construction, no ~50 MB download
  per build. The image's interpreter is treated as the execution environment;
  adb, scrcpy-server and node-pty remain strictly local (§26.4).
- **`/app/dependencies` → `/data/dependencies`** is a symlink, belt-and-braces: `start.sh`
  used to export `DEPS_PATH=$SCRIPT_DIR/dependencies` unconditionally, which put the
  hydrate (and the log) inside the image layer where `docker rm` threw it away. It
  honors an inherited `DEPS_PATH` now; the link stays so anything still reaching for
  the old path lands on the volume anyway.

### 26.3 Process model

```
PID 1  tini -g
         └─ /usr/local/bin/entrypoint.sh   (root: chown /data, then setpriv → uid 1000;
                                            --user: check /data is writable, then exec)
              └─ /app/start.sh             (bash restart loop: exit 75 / .restart marker)
                   └─ node dist/index.js
```

- **`tini -g`, not `tini`.** `-g` forwards `SIGTERM` to the whole process **group**, so
  it reaches node *through* the bash loop. Without it bash defers its trap until the
  foreground child exits, node never runs `gracefulShutdown()` (adb kill-server +
  service release), and `docker stop` SIGKILLs it after the grace period. Measured
  2026-09-03: exit 143 with the teardown unfinished. Rows 20.12 and 20.6 assert the
  fixed behavior: `docker stop` → exit 0 inside the 10 s grace, and the app's own
  "stop server & exit" → the *container* exits 0 and stays exited.
- **The entrypoint is root only long enough to `chown`.** A fresh named volume mounts
  root-owned; the shim creates `/data/dependencies`, `/data/home`, `/data/logs`, takes
  ownership only when it is actually wrong (a recursive chown on a populated tree
  costs seconds), exports `HOME=/data/home`, and `exec`s `setpriv --reuid=1000
  --regid=1000 --init-groups --inh-caps=-all`. `--inh-caps=-all` is not decoration:
  without it the stepped-down process inherits the ambient capability set.
  `HOME` lives on the volume because adb creates `$HOME/.android` on **every**
  invocation and aborts when it cannot — and because the key pair in it is the
  device-authorization identity, which should survive `docker rm`.
- **Started as another uid** (`docker run --user`, compose `user:`), the entrypoint
  has nothing to drop and cannot chown, so it checks instead: if `/data`,
  `/data/dependencies`, `/data/home` or `/data/logs` exists and is not writable by
  that uid, it exits 1 with a message naming the one-off `--entrypoint chown` command
  and the alternative (drop `--user`). Otherwise it creates the three subdirectories,
  exports `HOME=/data/home` and `exec`s the app. Before 2026-09-30 this branch just
  `exec`ed: a fresh (root-owned) volume died at boot with nothing naming the cause,
  and Docker's `HOME=/` for a uid with no passwd entry made adb abort on
  `Cannot mkdir '//.android'`. Row 20.21.
- **`start.sh` is reused unchanged**, restart loop included: exit code 75 or the
  `.restart` marker (a dependency-driven Node update) respawns node inside the
  container; a clean exit 0 ends the loop, the shell exits, and so does the
  container. There is no restart policy in `docker-compose.yml`, deliberately —
  rows 20.6 and 20.12 would be unfalsifiable with one.

### 26.4 The `/data` volume contract

One mount. `DATA_ROOT=/data` and `DEPS_PATH=/data/dependencies` are set in the image;
everything the app persists derives from them, and the layout mirrors the on-host
data root exactly:

```
/data/
  config.json        webPort, installMode, allowedHosts, frameAncestors …
  wsscrcpy.db        the SQLite store (users, sessions, per-user settings)
  dependencies/      adb, scrcpy-server, node-pty — hydrated on first boot
  logs/ws-scrcpy-web.log
  home/.android/     adb's key pair (HOME)
  control/           markers
```

- **First boot on an empty volume** hydrates `dependencies/` through the ordinary
  `DependencyManager.autoInstallMissing()` path (§13) — adb is downloaded, node-pty
  and scrcpy-server are copied in from the seed. It needs outbound network once. The
  `HEALTHCHECK` (`GET /api/config`, token-exempt) has a 180 s `start-period` for
  exactly that window. Row 1.9 covers the offline first boot and the Retry banner.
- **Subsequent boots** run from the volume: rows 20.11 and 20.9 assert that
  `docker rm` + a second `up` on the same volume re-downloads nothing, keeps the
  store's rows, appends to the log, and shows no first-run prompt.
- **The log is on the volume, not in `docker logs`.** The console echo is TTY-only;
  a container has no TTY. Read `/data/logs/ws-scrcpy-web.log` (`docker exec … cat`, or
  off the volume with a throwaway `--entrypoint cat` run of the image — the pattern
  `tests/e2e/support/dockerStack.ts` uses). Finding 20.14: until 2026-09-04 the path
  resolved under root-owned `/app` and the container wrote no log at all.
- **A bind mount works too**; the shim chowns whatever arrives. `docker run --user`
  skips the chown (nothing can chown from a non-root uid), so ownership is yours to
  get right: the entrypoint's non-root branch (§26.3) checks `/data` is writable,
  stops with exit 1 naming the chown when it is not, creates the subdirectories and
  sets `HOME=/data/home` when it is. Row 20.21.

### 26.5 Docker awareness

`WS_SCRCPY_DOCKER=1` in the image (compared against the literal `'1'`, so a compose
file that sets it to `0` disables it — `Boolean('0')` would not) does two things, both
in `Config` (§23 has the modal side):

1. **Presents as already configured** — a read-time overlay of `firstRunComplete:
   true` + `installMode: 'user'`, never written to `config.json`. Written, it would
   outlive the flag and suppress the welcome modal on any host that later mounted
   that volume.
2. **Exposes `docker: true`** on the `/api/config` runtime envelope and on
   `/api/service/status`, so the UI gates without a second probe: Settings → Service,
   → Updates and → Dependencies are replaced by a one-line note each, the top bar's
   `DependencyAlertCard` mounts inert, the Linux "install for all users" and
   "uninstall" rows are hidden, and the system-wide-install first-run modal never
   opens. **"stop server & exit" is NOT gated** — it is the same teardown `docker
   stop` relies on (row 20.6). Nor is **restart server** (0.5.9): `start.sh` restarts
   node on exit 75 (row 12.13).

   The three notes **name no image tag**, deliberately. The Updates note used to read
   *"update via `docker pull …:latest`"* and was wrong for the whole pre-1.0 window:
   `docker-publish.yml`'s `computeTags()` refuses to move `:latest` onto a beta (and
   `scripts/__tests__/docker-tags.test.mjs` pins that refusal), so `:latest` 404s
   today while `:beta` resolves. Naming `:beta` instead only moves the expiry date —
   it becomes wrong at the first stable release. "pull a newer image to update" is
   true in both eras and needs no second copy change at 1.0.

   Ordering is load-bearing, not incidental. `applyDockerGating()` runs **before** the
   Dependencies refresh in the `SettingsModal` constructor, because
   `refreshDependencies()` mounts a `DependencyPanel` that polls every 15 s and
   `TabStrip.replaceTabBody()` detaches the panel's element **without** stopping its
   interval — starting it and then swapping the body would leak a poll for the life
   of the page (§36). The unit assertion that no `/api/dependencies` request is made
   in a container is what pins that order.

**The container audit (2026-09-30) added the half that holds when a route is called
directly.** Hiding the UI is cosmetic; the server refuses too, so the UI gating never
has to be a security boundary. Each item is asserted by `docker-gating.spec.ts`
(rows 20.18 and 20.19) and unit-tested with a host control:

- **Host-only routes answer 409** `{ ok: false, error, reason: 'unsupported' }`
  through one helper, `refuseInContainer()` in `src/server/api/containerGuard.ts`.
  409 rather than 403, because the caller is permitted and the action simply does not
  apply; the copy names the container and the real remedy (`docker rm`, a reverse
  proxy, pulling a newer image, or docker's own port mapping). The routes: service
  install / uninstall / install-for-all-users / decline / app uninstall (§19.3); the
  updater's check, apply and settings (§22); dependency check and update (§13.2);
  every `/api/tls/*` route, the two reads included (§28); and a `PATCH /api/config` or `/api/settings/batch`
  that names a host-only key (`CONTAINER_HOST_ONLY_CONFIG_KEYS`: `installMode`,
  `firstRunComplete`, `webPort` and the four updater keys; §27.7).
- **`GET /api/service/status` short-circuits** to `{ supported: false, docker: true }`
  without probing the host for a unit, an `/opt` install or a decline marker.
- **The updater is never started** (`src/server/index.ts` skips
  `updateService.init()`). Before this it bailed only because `$APPIMAGE` happens to be
  unset in the image.
- **No update pill and no update poll** on the home page, and **no first-run wizard
  and no system-wide-update banner**: `src/app/client/containerGate.ts` answers each
  question false for `docker: true` explicitly (`mountsUpdateButton`,
  `showsWelcomeWizard`, `offersSystemWideUpdate`) instead of relying on the server's
  replies happening to keep the control quiet.
- **Settings → Server** (`applyServerContainerMode`, §27.3) hides the http and https port rows (the
  https port, its notes and the restart note under both, after 0.5.3) and makes "reset all my
  settings" send the per-user reset only, with no first-run `PATCH`. The https port's
  `/api/tls/state` read is never made there. **restart server** stays (0.5.9).
- **Settings → Local HTTPS** (`applyLocalHttpsContainerMode`, its own tab since 0.5.3) shows only a
  note naming the reverse proxy: no panel, no mkcert note, and no `/api/tls/*` read.
- **Settings → Embedding** (`applyEmbeddingContainerMode`, after 0.5.3): the note under the add row
  names the reverse proxy alone as the way to serve the app over https.
- **No browser is auto-opened** (`openBrowser.ts`, `inContainer`): there is no desktop.
- **Node.js and mkcert are not managed dependencies** (`hostOnly`, §13.1). The container's list is adb and scrcpy-server, and nothing in it names mkcert.
- **Local HTTPS is not supported in a container** (user decision, 2026-09-30). A
  reverse proxy in front of the container is the only supported HTTPS (§26.6). Beyond
  the refused routes (every `/api/tls/*` call, reads included), `Config.buildServers` binds no HTTPS listener in a container
  even when a certificate is on the volume (one carried over from a host install, or
  placed by hand); it logs a warning naming the certificate and serves HTTP only (D8,
  row 20.22).

### 26.6 Networking

- **Wireless ADB only.** No `--device`, no usbip. `adb connect <ip>:<port>` after the
  device's wireless debugging is on; the Android 11+ pairing hole (todo item 73)
  applies here exactly as on the desktop.
- **Reachability is the host's problem.** The image is network-agnostic. On the
  default bridge, `adb connect` and the scan's port-5555 probe reach the LAN through
  Docker's NAT, but the container sees only Docker's own subnet, so network scan asks
  for the LAN subnet (`GET /api/devices/scan/subnet` answers `{ container: true }`,
  §14.2.1; row 20.20). mDNS (quick scan, and pairing by QR) needs the container on
  the host's network: `--network host`, or `network_mode: host` in compose. The
  compose file publishes on `127.0.0.1` only, deliberately.
- **Streaming needs a secure context.** WebCodecs exists only on `https://` or
  `localhost`, so `http://<lan-ip>:8000` lists devices and refuses to stream (finding
  8.10; the device card says so). The README's *Serving the container over HTTPS*
  section gives the reverse-proxy recipe; the three rules it states — `allowedHosts`
  lists the name, `Host` is forwarded unchanged, WebSocket upgrades pass — are §24's
  layers seen from the proxy's side. **The app's own Local HTTPS (§28) is off in a
  container**: every `/api/tls/*` route answers 409, the two reads included (since 2026-10-01; the page never asks for them there, and a container carries no hint of the local CA), and the Local HTTPS tab shows only a note,
  so the reverse proxy is the only supported HTTPS.

### 26.7 Verification

- **`build-and-test` builds the image on every PR** (`docker buildx build --load`,
  no push) and runs the `@docker` tier against it (`npm run test:e2e:docker`, the
  same specs as the fast tier plus the container rows). The eight `@docker-host` rows
  drive the docker CLI on the host — compose stacks of their own, a `docker stop`, a
  `docker pull`, a `docker run --user`, a container recreated over a planted certificate
  — and run in CI only; qa-harness's runner has no docker CLI by design
  (`tests/e2e/README.md`).
- **Smoke module 20** is the container path's manual checklist; the coverage register
  carries each row's status.
- **qa-harness** runs the container tier and the device tier nightly against the
  digest-pinned image in its `subjects/wssw-linux.lock`.

### 26.8 Key Files

| File | Purpose |
|------|---------|
| `Dockerfile` | Two stages, digest-pinned trixie base, seed symlinks, `HEALTHCHECK`, `tini -g` entrypoint |
| `docker/entrypoint.sh` | Root shim: `/data` ownership, `HOME=/data/home`, `setpriv` step-down; the `--user` branch's writability check |
| `start.sh` | The reused restart loop (exit 75 / `.restart` marker) |
| `scripts/fetch-tini.mjs` | Downloads the pinned static `tini` and verifies its SHA256 |
| `docker-compose.yml` | The developer / CI quickstart; the stack `playwright.docker.config.ts` starts |
| `.github/workflows/docker-publish.yml` | Tag-push trigger, Scout gate, channel-tag rule, push |
| `src/server/Config.ts` | `dockerMode` — the `WS_SCRCPY_DOCKER` overlay and the `docker: true` envelope field |
| `src/server/api/containerGuard.ts` | `inContainer()`, `refuseInContainer()` (the 409s) and `CONTAINER_HOST_ONLY_CONFIG_KEYS` |
| `src/app/client/containerGate.ts` | The home page's container decisions: wizard, system-wide banner, update pill |
| `tests/docker/*.yml`, `tests/e2e/support/dockerStack.ts` | Spec-owned stacks and the docker helpers for the `@docker-host` rows |
| `tests/e2e/docker-gating.spec.ts` | Rows 20.1, 20.2, 20.4, 20.5, 20.7, 20.9 and 20.17-20.20: the container's gated UI, its 409s and first-boot hydration |
| `tests/e2e/container-user.spec.ts` | Row 20.21: `docker run --user`, refused and chowned |
| `tests/e2e/container-https.spec.ts` | Row 20.22: a certificate on `/data` binds no HTTPS listener in a container (D8) |
| `docs/specs/2026-06-09-sp4-docker-image-design.md` | The design, with §16's amendments (trixie, registry, arm64, adb's URL) |

---

## 27. Settings: Tabs, Staged Saves and the Batch Write-Ahead Log

Settings was one long scrolling panel in which each control wrote as soon as you
touched it. It is now a tabbed dialog in which most controls **stage** a value,
and one dialog-level **Save** applies the whole set as a batch. Three layers
carry that, and they are deliberately separate.

### 27.1 The three layers

| Layer | Where | What it owns |
|---|---|---|
| Staging | `src/app/client/settings/StagedSettingsStore.ts` | Registered fields, their baselines, and the change list. No DOM, no network. |
| Transport | `src/app/client/settings/SaveRunner.ts` → `src/server/api/SettingsBatchApi.ts` | One `POST /api/settings/batch`. Apply order and the WAL transitions live server-side. |
| Durability | `src/server/db/migrations/002_pending_settings.ts`, `PendingSettingsStore.ts`, `reconcilePendingSettings.ts` | The `pending_settings` write-ahead log and its boot-time reconciliation. |

`SaveRunner` is a thin client on purpose. Doing the ordering in the browser
would put the "`webPort` last" guarantee in browser JavaScript, and spreading
the WAL transitions across separate round trips would make
mark-completed-before-restart a race rather than a fact.

### 27.2 The store, and what it refuses to know

`StagedSettingsStore` holds a `StagedField` record per registered id (`id`,
`label`, `initial`, an optional `format`) plus the current value.

- `changes()` compares each current value against its baseline with `Object.is`
  and emits `{ id, label, from, to }` for the ones that differ. Typing a value
  back to its original therefore **removes** it from the list — the store
  compares, it does not latch.
- `register()` moves the baseline, so a tab that re-registers from its own
  refresh re-baselines rather than staging a change. The Updates and Server tabs
  both build with `null` initials and re-register once their `/api/updates/status`
  and `/api/config` reads land; without that an untouched dialog would sit
  permanently dirty at `null → …`.
- `commit()` adopts the current values as the new baseline, which is what a
  successful save calls so the dialog stops reporting an applied batch as staged.
- `subscribe()` is a bare "something changed" signal, and it is what keeps the
  Save button honest. There is no DOM event that reliably means "something was
  staged": the Updates check-interval field commits from a 500 ms debounce timer,
  so its `input` event fires well before the value reaches the store, and the
  commit itself fires nothing at all.

The important property is negative. `set()` on an unregistered id is **silently
ignored**, so a field nobody registered can never appear in `changes()`. The
action-only tab (Service) registers nothing, which makes "actions must not
appear in the change summary" a structural fact rather than a rule someone has to
remember — and a future action cannot leak into the summary by oversight.
Embedding registers exactly one field, `frameAncestorsAdd` (its pre-approvals,
§27.4); its **revoke** is still an action and registers nothing. Users likewise
registers one, `allowRemoteAdmin` (0.5.5, §24.0); its manage-users button and login
toggle are still actions.

### 27.3 The tabs

`TabStrip` (`src/app/client/settings/TabStrip.ts`) builds every tab body **once,
eagerly, in the constructor**; `activate()` only toggles the `hidden` attribute
and never rebuilds. Two consequences:

- **Switching tabs keeps staged edits and never prompts.** Nothing is torn down,
  so in-progress edits survive without the store re-hydrating the DOM. Prompting
  between tabs of a single dialog trains people to click through prompts.
- Every section is in the DOM from the start, which is what the pre-tabs
  regression tests (and `SettingsModal`'s unconditional refresh calls) assume.

Tabs, in order, each gated by `canSeeSection` on the caller's role except Server:
**Users**, **Embedding**, **Updates**, **Service**, **Dependencies**,
**Server** (always built — it carries the user-level reset row), **Local HTTPS**
(admin-only; its own tab since 0.5.3, `LocalHttpsTab.ts`). A caller may ask
for a starting tab (`new SettingsModal({ initialTab: 'dependencies' })`), which
is what the home page's dependency alert uses; an id that was never built is a
no-op and lands on the first tab.

Container mode swaps the Updates, Service and Dependencies bodies for the locked
copy through `TabStrip.replaceTabBody()`, not a direct `replaceWith` — a fresh node
carries no `hidden` attribute, so a direct swap rendered visible beside whatever tab
was actually active and orphaned the strip's cache. The Server tab stays, and
`applyServerContainerMode()` (`ServerTab.ts`) applies its two container decisions:
the http port row is hidden (the port inside the image is always 8000), with the https
port row and its notes beside it (Local HTTPS is not supported there), and "reset all
my settings" stops sending the first-run reset (§26.5). The Local HTTPS tab stays too:
`applyLocalHttpsContainerMode()` (`LocalHttpsTab.ts`) shows only a note naming the
reverse proxy, and a later service status never builds the panel over it.

**Layout (0.5.5).** Every tab but Dependencies builds its DOM through
`src/app/client/settings/settingsLayout.ts`, which replaced six identical private
`buildSection` / `buildRow` copies (and two of `buildDynamicLabelRow`): a `section`
holding its `h3` title and a `.settings-card` (the Dependencies card's border, radius
and `--settings-card-bg` background, declared in both theme blocks of `app.css`), the
card holding `.settings-item`s, each one setting's `display: contents` row plus the
notes under it, laid out on a two-column grid whose labels column is 18rem everywhere
(20rem before the cards; the card's padding took the difference). The items are made
when the tab builds its rows, not inferred afterwards, because only the builder knows
which notes belong to which row, and the tabs show and hide both long after. The
dividing line is a `border-top` on every showing item that follows a showing item
(`modal.css`): a `border-bottom` cleared on the last one showing would need a `:has()`
inside a `:has()`, which CSS does not allow. "Showing" is read off the `hidden`
attribute, so an item whose children are all hidden takes no space, and rows are hidden
through `setRowShown`, which sets the attribute as well as the inline `display` their
`display: contents` needs. A row with no control (`buildRow(label, null)`) lets its label
span both columns. Server and Local HTTPS are split tabs (`buildSplitSection` +
`addCard`): the title stays in the DOM, `visually-hidden`, so a screen reader and the
e2e suite still find the tab by it, and each card has an `h4` heading at the title's
size. Server's **Ports** card is hidden with its heading (`setCardShown`) until the
dialog knows it is on a host, and stays hidden in a container. Where the admin API will
not answer the page, Ports and Application are hidden and one card with no heading
(`addUntitledCard`; 0.5.8) shows the note under Settings; `modal.css`'s
`.settings-card + .settings-card` gives it the top margin a heading would (§24.0).
The Local HTTPS subject box is an editable combobox (`src/app/client/settings/Combobox.ts`, the APG pattern:
`role="combobox"`, `aria-autocomplete="none"`, a `listbox` that always lists every
candidate, keyboard and Escape handling) rather than a native `<datalist>`, which filters
its options by the box's value.

**Every tab reports an action's result on ONE status line** (0.5.5,
`buildTabAlert` in `settingsLayout.ts`): the last element of the tab's section, below
and outside its cards, so it never reads as part of the last one (`.settings-tab-alert`,
hook `data-settings-alert`; the Local HTTPS one keeps `data-tls-alert` too). It is a
`role="status"` live region, and so it is never `hidden`: a live region that appears
together with its text may not be announced, so it stays in the accessibility tree,
EMPTY when idle, and `.settings-tab-alert:empty` takes its margin away. "Hides" below
means it empties. A success hides after 5 s and an error after 10 s; a new
message replaces the old and restarts the clock, and a busy message (`saving…`,
`removing the system service…`, `restarting → redirecting…`) stays until its result
replaces it. `addCard` puts a split tab's later cards above it, and closing the dialog
destroys every line (`destroyTabAlerts`), so nothing hides or shows after the dialog has
gone. On it: the login toggle's failures (Users); change password's `saving…` /
`password changed` / its refusals, log out's failure and install for all users' failure
(Server); a revoke that never reached the server (Embedding, which used to write it into
the list); a check or an apply that failed (Updates, whose action-row label keeps the
update state); an install or uninstall that failed, with the card left as it was and its button
back (Service, which used to replace the card with the error and an in-card **retry**),
or one that HAPPENED but whose hand-off was not seen to finish (the install's
take-over timed out, no fresh instance after an uninstall), where the card is read
again instead, so no button offers to repeat it; a dependency install or update
that failed, as `install failed: <message>` / `update failed: <message>` / `…failed: could not reach the server.` (Dependencies, which used the browser's `alert()`); every Local HTTPS result;
and the dialog's own save (§27.5), on the line of the tab on screen. What stays beside
its control is what describes the control rather than an action's outcome: a field's
validation (the port range and collision lines, the Embedding add row, the
change-password blank check, and since 0.5.5 the Updates interval and owner refusals,
each under its own field) and standing state (gate notes, the restart note, the
privilege warning, `already installed for all users (/opt)`, the loading and
"couldn't reach server" placeholders, the Updates state text, the note after a
system-scope uninstall).

### 27.4 What stages, and what still writes immediately

`SettingsBatchApi.STAGEABLE_IDS` is an **allowlist** — an id absent from it is
refused outright with a 400 rather than passed to a writer that might accept it:

```ts
export const STAGEABLE_IDS: ReadonlySet<string> = new Set([
    'webPort',
    HTTPS_PORT_ID, // 'httpsPort', the Server tab's https port (after 0.5.3)
    'channel',
    'autoUpdate',
    'updateCheckIntervalMinutes',
    'githubOwner',
    FRAME_ANCESTORS_ADD_ID, // 'frameAncestorsAdd', src/common/embedderOrigin.ts
    REMOTE_ADMIN_ID, // 'allowRemoteAdmin', src/common/remoteAdmin.ts (0.5.5)
]);
```

**The https port stages beside the http port (after 0.5.3).** Until then it sat on
the Local HTTPS tab with its own **ok** button and route. The Server tab's
**https port** row (`ServerTab.ts`) now registers `httpsPort` (label `HTTPS port`)
and Save sends it in the batch, where `SettingsBatchApi` validates it with
`validateHttpsPortInput` (1-65535, as `POST /api/tls/https-port` does) and applies
it with `Config.setHttpsPort`, second to last, straight before `webPort`
(`orderChanges`). It is not an `AppConfig` key, so like `frameAncestorsAdd` it has
its own branch in the apply loop. Before the WAL row, a container refuses it with
the `/api/tls/*` copy, and **both ports are validated** -- the https port with
`validateHttpsPortInput`, the http port (`webPort`) with `validateWebPortInput` (the rule
`updateAppConfig` applies) -- so the port changes in a batch land together or not
at all, and a string `"8443"` cannot slip past the equal-ports check. A batch whose
resulting http port would equal its https port is refused with **409**
(`portCollision.ts`), whichever side moved, but **only while Local HTTPS has a
certificate** (`CertService.getState()` reports `ready`): without one there is no
https listener to collide with, and an http port of 8443 is accepted as it always
was. `PATCH /api/config` applies the same rule to a `webPort`, through the same
helper. The tab refuses the same thing inline on the row being edited, also only
while a certificate exists, and fixing it from either row stages the other row's
value. **One restart covers either port moving**: a moved https port schedules the
same exit-75 restart as a moved http port, and the response names each moved port,
`redirectPort` (http) and `redirectHttpsPort` (https). The page follows the
listener it is served by (`restartRedirectUrl`, SettingsModal.ts): an http page to
the new http port, an https page to the new https port, and a page whose own port
did not move reloads on it once the server is back. The row is editable once
`/api/tls/state` reports a certificate (`status: 'ready'`) and mkcert is installed
or its state cannot be told; an mkcert state the server cannot report does not
hold the row shut on its own. It reads both on the dialog's non-container path
(`refreshServerHttps`), and again after a dependency install and after Local HTTPS
generates or revokes a certificate (the panel bubbles `ws-tls-cert-changed`,
`TLS_CERT_CHANGED_EVENT`); a staged value is dropped whenever the row closes. Both
port rows are built hidden and shown by `applyServerHostMode` once the dialog knows
it is on a host, so nothing of them flashes in a container.
`POST /api/tls/https-port` stays for external callers; nothing in the UI calls it.

Three things the allowlist implies, all easy to state wrongly:

- **`githubOwner` stages like the rest.** The Updates tab's GitHub-owner field
  used to write immediately on blur via `PATCH /api/updates/config`; it now
  registers with the store and rides the batch, so closing the dialog without
  Save leaves it untouched. `PATCH /api/updates/config` still accepts the field —
  nothing was removed from the endpoint — the tab simply no longer calls it. In a
  container it answers 409, as every updater route does (§26.5).
- **"check for updates now" and "apply update" are actions**, as are everything
  on Service, Users' **manage users** and **login** toggle, Embedding's
  **revoke**, and the Server tab's reset / change password / log out / install
  for all users / restart / stop & exit / uninstall. They fire on click and register
  nothing.
- **Remote admin without sign-in stages** (0.5.5). The Users tab's checkbox
  registers `allowRemoteAdmin` (label `Remote admin without sign-in`, `on` /
  `off`) and Save sends it; the batch applies it through `updateAppConfig`, so
  turning it off removes the key from `config.json` as `PATCH /api/config`
  always has (§24.0).
- **Pre-approving an embedder stages; revoking one does not** (0.5.3). The
  Embedding tab's **add an embedder** row (address, optional port, scheme
  `http` / `https` / `http & https`) validates with `embedderOriginsFromInput`
  (`src/common/embedderOrigin.ts`) and stages the resulting origins as
  `frameAncestorsAdd`, whose `to` is the array of origins to add and whose
  `from` is always `[]`. The origins are built with `new URL(...).origin`, the
  same normalization `parseFrameAncestorOrigin` applies and a browser uses for
  `Origin`: lowercased, and a scheme's default port (80 / 443) dropped, so a
  blank port and a typed `80` with http stage the identical `http://host`. That
  is what makes the tab's duplicate check exact: an origin already approved or
  already pending is never staged twice. **An IPv6 address is refused** (0.5.3
  review): the CSP host-source grammar has no IPv6 literals, so a browser
  discards a `frame-ancestors` source such as `http://[::1]:47812` and the
  embedder stays blocked while the list says it is allowed. The add row answers
  any IPv6-looking address, bare or bracketed, with port or without, with
  `IPV6_EMBEDDER_ERROR` (*browsers don't accept ipv6 addresses for embedding;
  use a hostname (such as localhost) or an ipv4 address.*). The server refuses
  one at the one parser every path shares, `parseFrameAncestorOrigin`
  (`src/server/security/frameGuard.ts`), and `isIpv6FrameAncestor` lets each
  caller give it its own reason: `POST /embed-request` answers 400 with the same
  message, so no prompt is raised; a `frameAncestorsAdd` save is refused as
  `"<origin>": <message>` before anything is written; and `sanitizeFrameAncestors`
  skips an IPv6 entry left in `config.json` by an earlier version with a warning
  that it never allowed embedding. A skipped entry is not listed (nothing live to
  revoke); `saveToDisk` preserves the raw key through unrelated saves, and the
  entry is dropped the next time the embedder list itself is written, since
  `applyAndPersistFrameAncestors` writes the in-memory list whole. Pending
  entries are listed with a `pending — saved when you click save` tag and a
  **remove** button; removing the last one sets the field back to its frozen
  baseline array, because the store compares with `Object.is` and a fresh `[]`
  would leave Save enabled over nothing. After a successful Save, `commit()`
  makes the staged array the baseline, so the tab notices its field is no longer
  a change, re-registers it empty and re-reads `/api/embed-origins`. Revoke stays
  an immediate, confirmed `POST /api/embed-origins/revoke`. **`http & https`
  takes no port** (after 0.5.3): one port cannot be both schemes' default, and
  port 80 with it used to stage `https://host:80`. While it is chosen the port box
  is emptied and disabled, with a note under the row, and
  `embedderOriginsFromInput` refuses it with any port (`BOTH_SCHEMES_PORT_ERROR`).
  That refusal is the form's alone (user decision after 0.5.3): the batch receives
  only the origins, so it cannot tell a `both` add from two single ones and
  refuses no scheme/port pair, and a hand-built request can still stage
  `https://host:80`. A standing
  note under the add row says an https page can embed the app only when it is
  served over https too, naming local https or a reverse proxy on a host and the
  reverse proxy alone in a container (`applyEmbeddingContainerMode`).

**Every staged text/number field refuses bad input the same way**: the typed
value stays on screen, an inline message says what is wrong, and nothing is
staged. That covers `webPort` (`ServerTab`), the check interval and the GitHub
owner (`UpdatesTab`). A refusal is a no-op on the store, never a rollback of it —
so an earlier value that *did* pass the guard stays staged, and the field and the
store can legitimately show different things until the entry is corrected. The
guards exist because `Config.validateField` rejects by **throwing**, which the
batch endpoint turns into a 400 for the whole batch at Save time.

`PATCH /api/config` **still exists and still accepts `webPort`**, restart
scheduling included (`src/server/api/ConfigApi.ts`). What the tabs work removed
is the Server tab's own per-field Save button and the call it made; the endpoint
underneath is unchanged. In a container a `PATCH` naming `webPort` (or any other
key in `CONTAINER_HOST_ONLY_CONFIG_KEYS`) answers 409: docker's port mapping owns
the port there (§26.5).

### 27.5 Save

The dialog footer carries one Save for every tab. It starts disabled and
`syncSaveButton()` keeps it at `this.saving || store.isDirty() !== true` — the
in-flight guard is an equal partner with dirtiness, not a refinement, because the
tabs stay interactive while a batch is in flight and the store's own subscription
would otherwise re-enable Save mid-request.

`performStagedSave` (`src/app/client/SettingsModal.ts`) is the whole flow, and
the order of its calls is the behavior:

1. **The summary is not bypassable.** `confirm` is awaited before `save` is
   reached on every path in, and a refusal sends nothing.
   `SettingsSummaryModal` renders straight from the same `changes()` array that
   is sent, one `label: from → to` line per change, so it cannot disagree with
   what will be applied. A batch containing `webPort` also gets the restart
   warning.
2. **A failure leaves the store alone.** No `reset()` and — above all — no tab
   refresh, since `refreshUpdates()` / `refreshServer()` re-register their fields
   with server values and would silently discard every staged edit. A refused
   batch leaves the dialog open, the changes staged, and the reason on the status
   line of the tab on screen (§27.3; it was a line in the footer until 0.5.5),
   named by the change's **label** rather than its wire id. A change can carry a
   `warning` for the summary to show under its list (`StagedField.warning`): remote
   admin turned off by the device that is admin only because of it.
3. **A restart redirects.** On `restartRequired` with a numeric `redirectPort`,
   the dialog says `restarting → redirecting…` on the tab's line, as a busy
   message that stays up, and navigates
   `RESTART_REDIRECT_DELAY_MS` (4000 ms) later to that port on **this browser's
   own origin** — the server names only the port, because a server-built
   `localhost` URL sends every off-box client to its own machine. The delay is
   the supervisor's window to rebind; navigating immediately gets a connection
   refused.

### 27.6 Closing with unsaved changes

`closeIntent(store)` is a pure function of the store: dirty → `prompt`, clean →
`close`. Every dismissal route (Escape, the backdrop, the ×) goes through it.

The prompt offers **save / discard / cancel**. `cancel` means cancel — back to
the dialog with everything still staged — and every *ambiguous* dismissal of the
prompt itself (Escape, backdrop, ×) resolves `cancel`, the only choice that
cannot lose work. `save` runs the identical path the Save button does, summary
included, so a refused batch leaves the dialog open instead of closing the
changes away. A re-entrancy guard stops a second prompt stacking on the first,
and a dismissal arriving while a batch is in flight is dropped: "what about your
unsaved changes" has no honest answer while the save that would resolve it is
still outstanding.

### 27.7 The batch endpoint

`POST /api/settings/batch`, gated by `requireOperator` (loopback, or a signed-in
admin session, or the explicit remote-admin opt-out). The body is
`{ changes: Change[] }`, read through `readBodyCapped` — an oversized body is
413, malformed JSON is 400.

**Order: `webPort` LAST, always.** `orderChanges()` partitions the list so every
other change applies first. `webPort` is the only change that ends the process —
`restartRequired` → the `.restart` marker → exit 75 → the supervisor restarts on
the new port — so anything applied after it can be lost. Making it terminal is
what guarantees nothing is stranded.

Failure is one shape for both paths: mark the WAL row `failed` with
`<id>: <message>`, answer 400 with `{ ok: false, applied, failed: { id, error } }`,
and end the batch. Reaching a validation failure from the UI is now possible in a
way it was not before, because the per-field Save that used to pre-screen the port
is gone.

A batch naming an id outside `STAGEABLE_IDS` is refused **before** the WAL row is
written, so a rejected batch leaves no trace to reason about later. In a container,
so is a batch naming a host-only key (`webPort` or an updater key): 409
`reason: unsupported`, the same refusal `PATCH /api/config` gives (§26.5).

**`allowRemoteAdmin` carries two pre-WAL checks** (0.5.5, `remoteAdminRefusal`),
in the same rejected-apply shape: a value that is not a boolean is 400 (`allowRemoteAdmin must be a boolean`),
and turning it off while `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1` forces it on is 409 with
`REMOTE_ADMIN_FORCED_MESSAGE`, since nothing the save writes could change what the
server does. Every `allowRemoteAdmin` change in a batch is checked, not only the
first. `PATCH /api/config` refuses `{ allowRemoteAdmin: false }` while forced the same
way (409, the same copy). A container allows it, as `PATCH /api/config` does: it is
not a host-only key.

**`frameAncestorsAdd` carries two extra pre-WAL checks** (0.5.3), both answered in
the rejected-apply shape (`{ ok: false, applied: [], failed: { id, error } }`), so
the dialog names the change and nothing in the batch has been applied:

- **From this machine only: 403** `embed permission is decided on this machine
  only` (`EMBED_DECIDED_LOCALLY_ERROR`, shared with `EmbedRequestApi`). Granting
  permission to frame the app is the same decision as approving a consent prompt,
  and those routes are admin **and** loopback. `requireOperator` alone would also
  admit a signed-in admin or the remote-admin opt-out from off-box.
- **A usable value: 400** from `frameAncestorsAddRefusal()` unless `to` is a list
  of 1-32 strings that `parseFrameAncestorOrigin` accepts — the validator the
  config loader and the consent prompt use, so an origin meets one standard however
  it arrives.

In the apply loop it is routed to `Config.addFrameAncestors()` instead of
`updateAppConfig` (`frameAncestors` is not an `AppConfig` key): the consent
prompt's store, validated all-or-nothing again, applied to the running server
(`setFrameAncestors`) and written to `config.json` once, with every other key
kept. It is not host-only, so a container accepts it as it accepts a consent
approval — though only from loopback, which in a container is normally nobody.

**Routing: the per-user `SettingsApi` must yield this path.** It is registered
first and used to claim every `/api/settings…` URL, answering 404 for a path it did
not know, so Save was answered 404 on every install from the tabbed dialog (#692,
2026-09-14) until #804 (beta.156). The batch tests called this handler directly and
no end-to-end test drove Save; the container tier found it while testing row 20.18.
A test now runs the two handlers in the server's own order.

### 27.8 The write-ahead log

Migration 002 adds `pending_settings`:

```sql
CREATE TABLE pending_settings (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    status     TEXT    NOT NULL CHECK (status IN ('pending','completed','failed','abandoned')),
    changes    TEXT    NOT NULL,
    error      TEXT
);
```

It lives in SQLite rather than browser storage because a `webPort` change moves
the server to a new **port**, which is a different **origin** — `localStorage`
from the old origin is unreadable after the redirect. The data root survives both
the restart and the origin change.

The four statuses, and the exactly-one-terminal-mark rule:

| Status | Written | Means |
|---|---|---|
| `pending` | `create()`, before anything is applied | The batch was accepted and is being applied. |
| `completed` | after the last successful apply | Everything in the batch was written. |
| `failed` | on a rejected apply, with the error | One change was refused; the batch stopped there. |
| `abandoned` | at boot, by `reconcilePendingSettings` | A previous instance died mid-batch. |

**`completed` is marked after the config write but before the restart is
scheduled.** Past the scheduled restart we may never get another instruction in,
and the row would still read `pending` when the process dies. The harm of that is
not a double-apply — boot never replays such a row (below) — it is an audit trail
saying a change was *abandoned* when it had in fact already been written to
`config.json`, which is precisely the record someone reads to explain why the
port moved. A `completed` row written at that point is inert by comparison: it
describes a write that did happen. Equally, a rejected port must not leave a
`completed` row claiming a write that threw, which is why the mark sits after the
`updateAppConfig` call and not before it.

**A `pending` row at boot is abandoned, never re-applied.**
`reconcilePendingSettings` runs in `src/server/index.ts` before any API handler
can accept a new batch: it logs each stranded row, marks it `abandoned`, and
stops. Silently applying settings a user may not remember confirming is worse
than losing them, and the durable row still explains what happened. The same pass
prunes **finished** rows older than the retention window (90 days) so the table
stays bounded; `pending` rows are never pruned.

### 27.9 Key files

| File | Purpose |
|---|---|
| `src/app/client/settings/StagedSettingsStore.ts` | Registered fields, baselines, `changes()` / `commit()` / `reset()` |
| `src/app/client/settings/TabStrip.ts` | Eager build, `activate()`, `replaceTabBody()` |
| `src/app/client/settings/SettingsSummaryModal.ts` | The pre-save review list, rendered from `changes()` |
| `src/app/client/settings/closeIntent.ts` | `prompt` vs `close`, as a pure function of the store |
| `src/app/client/settings/SaveRunner.ts` | `runSave()` and the `res.ok` normalization of a refused batch |
| `src/app/client/settings/tabs/*.ts` | Users, Embedding, Updates, Service, Dependencies, Server, Local HTTPS |
| `src/app/client/settings/settingsLayout.ts` | The shared section / card / item / row builders every tab but Dependencies uses (§27.3, Layout), and every tab's status line (`buildTabAlert`, §27.3); the refusal notes (`buildRefusedNote`, §24.0) and the untitled card the Server tab shows one in (`addUntitledCard`, §24.0) |
| `src/app/client/settings/Combobox.ts` | The editable combobox the Local HTTPS certificate subject uses |
| `src/app/client/SettingsModal.ts` | Tab assembly + role gating, the footer Save and where its result is reported, `performStagedSave`, `performDirtyClose`, the dirty-close prompt, `reopenIfAdminLost` (§24.0) |
| `src/app/client/DependencyAlertCard.ts` | The top-bar dependency-update indicator (§14.3) |
| `src/server/api/SettingsBatchApi.ts` | `STAGEABLE_IDS`, `orderChanges()`, `frameAncestorsAddRefusal()`, `remoteAdminRefusal()`, the apply loop and the WAL marks |
| `src/common/remoteAdmin.ts` | `REMOTE_ADMIN_ID` and the forced-on copy, shared by the batch and Settings → Users (§24.0); `OPERATOR_REFUSAL_ERROR`, the operator gate's refusal string, shared by the server and the client's refusal check (0.5.6) |
| `src/common/embedderOrigin.ts` | `FRAME_ANCESTORS_ADD_ID`, the Embedding add row's address / port validators and origin builder |
| `src/server/db/PendingSettingsStore.ts` | The WAL rows and their transitions |
| `src/server/db/reconcilePendingSettings.ts` | Boot-time abandon + prune |
| `src/server/db/migrations/002_pending_settings.ts` | The `pending_settings` table |

---

## 28. Local HTTPS

Streaming needs a secure context: the browser exposes its video decoder (WebCodecs) only on
`https://`, `http://localhost`, or `http://127.0.0.1`, so `http://<lan-ip>:8000` lists devices and
plays nothing (§24, and the README's Access-control section). Local HTTPS closes that gap without a
domain, a public CA, or a reverse proxy: a **Settings → Local HTTPS** tab (its own tab since 0.5.3, right after Server; until then a section of the Server tab) drives a
vendored, hardened fork of `mkcert` (`bilbospocketses/mkcert` — see §13's dependency-manager pattern,
which this dependency joins) to mint a certificate for this machine's LAN IP or a chosen hostname,
and an HTTPS listener starts alongside the existing plain-HTTP one once that certificate exists. The
design rationale, the measured facts it rests on, and the decisions that were explicitly rejected
live in `docs/superpowers/specs/2026-09-18-local-https-design.md` — this section covers what the
code actually does. That spec is the design as of 2026-09-18: its mkcert pin, its Windows TLS path and
its token-gated CA download have since changed, and §28.2, §28.4 and the route list below supersede it
on each.

**Host installs only.** Local HTTPS is not supported in a container (user decision, 2026-09-30):
every `/api/tls/*` route answers 409 there, the reads included (2026-10-01), naming the reverse proxy, and the Local HTTPS tab shows only a note
in place of the panel. A reverse proxy in front of the container is the only supported HTTPS for the
image (§26.5, §26.6).

The admin-gated `/api/tls/*` routes (`src/server/api/TlsApi.ts`) are the whole server-side surface:
`GET /state`, `POST /generate`, `POST /revoke`, `GET /ca-root` (rate-limited to 10 downloads per 60
seconds, tracked on the one `TlsApi` instance the composition root constructs — handing out a root CA
is the shape of a malware-delivery step even though this CA is only dangerous to whoever installs
it; the test seam `WS_SCRCPY_CA_ROOT_RATE_WINDOW_MS` lengthens the window and is ignored unless it is a
finite number above 60000, so it can make the limit stricter but never turn it off — e2e row 21.10 runs
its spec-owned server with a one-hour window), `POST /exposure`, and `POST /https-port` (kept for external callers; Settings stages the port through `POST /api/settings/batch` since after 0.5.3, §27.4). The admin gate runs **before** the route table, so a
route added later cannot land ungated.

**Every write also needs proof of operator (since 2026-09-27, item 153), and the reads do not.** The
gate is keyed on the method: `GET`/`HEAD` go through `requireAdmin`, anything else through
`requireOperator` (§24.0), so a write route added later is operator-gated too. Before this, in open
mode, any LAN client that had loaded a page could regenerate the CA every device trusts, revoke it,
change the exposure, or restart the server through the port. The two reads stay reachable off-box on
purpose: a second machine opening Settings → Local HTTPS to download the CA is the feature
(smoke 21.2), so the panel still renders there, and a write from it is answered
`403 {"error":"admin actions are limited to this machine"}`, which the panel shows as it is.
`WS_SCRCPY_ALLOW_REMOTE_ADMIN=1` and a signed-in admin session pass the gate as they do everywhere else.

**`GET /ca-root` needs no instance token (since 2026-09-27)**, unlike every other route here: a device
installing the CA has never loaded the page, so it has no cookie. In open mode, where everyone is the
implicit admin, a bare link, a QR code or `curl -k https://<LAN IP>:<https port>/api/tls/ca-root`
(`-k` because the device does not trust this CA yet; that is why it is fetching it) therefore downloads
`ws-scrcpy-web-local-ca.crt` directly. The file holds PEM; since 0.5.3 it is named `.crt` (it was
`.pem`), one name for every device, from `CA_ROOT_DOWNLOAD_FILE_NAME` in `src/common/CaDownload.ts`, which
the panel's save uses too. Every platform the install guide covers, and Firefox, accepts a PEM
certificate under `.crt`, and Linux's `update-ca-certificates` reads only `*.crt`. The per-OS install
steps are not in the panel any more: one line links to section 4 of `public/help/certificate-subject.html`,
opening in a new tab, in the app's theme (`helpLink.ts`). It does not bypass sign-in: in locked mode `AuthGate` answers a
caller with no session 401 before this handler runs, and the admin gate answers a signed-in non-admin
403. The rate limit and the per-download log line are unchanged.

### 28.1 `CertService` — the certificate lifecycle

`src/server/tls/CertService.ts` owns four operations against dependency-injected `CertServiceDeps`
(`run`, `exists`, `readFile`, `chmod`, `removeCaRoot`, `removeLeaf`, `ensureCaRootDir`, plus
`paths`/`mkcertExe`/`platform`) — the whole class is testable without ever spawning mkcert. The only
place those dependencies are bound to real `fs`/`child_process` is
`src/server/tls/createCertService.ts`'s memoized `getCertService()`; every other construction in the
test suite is a fake.

- **`generate(kind, value)` validates before it destroys anything.** The subject is checked against
  `isConnectAddress` (rejecting a `:port` suffix, which that function otherwise allows for its usual
  connect-address callers) and cross-checked against `kind` with `isIP` — a caller-supplied `kind`
  that doesn't match the value's actual shape would otherwise mint a certificate whose real SAN type
  falls outside the constraints built for the other type, failing silently in a browser with nothing
  in this stack having reported a problem. A hostname subject additionally may not be a real
  internet TLD, any of IANA's delegated list (`src/common/ianaTlds.ts`, generated by
  `scripts/refresh-iana-tlds.mjs`, which keeps the list's `# Version …` line), nor one of a short
  explicit list of second-level public suffixes (`co.uk`, `com.au`, …; `src/common/publicSuffix.ts`,
  **not a Public Suffix List implementation**). The reason is the name constraint itself: mkcert's
  `cert.go:512` appends the subject **and its entire subtree**, and an RFC 5280 dNSName constraint
  covers the subtree in any case, so the CA permits the subject and everything beneath it, never the
  subject alone. Measured in the 0.5.5 review: mkcert with the subject `de` produced
  `Permitted: DNS:de, DNS:.de`, and a leaf for `bank.de` signed by that CA passed `openssl verify`.
  Every device that installed such a CA accepts that leaf from anyone who presents it, an
  interceptor on the path included; DNS has no part in it, so "the name only reaches what the
  devices resolve" is not a defense. Hence any real TLD is refused (user decision 2026-10-09), `dev`,
  `app` and `media` with `com` and `de`. A one-word name that is not delegated (`htpc`, `nas`,
  `localhost`, and `lan`, `local`, `home`, whose LAN-wide reach the user accepted) is allowed since
  0.5.5; until then a hostname needed two labels, with `localhost` the one exception, beside a
  hand-picked list of 25 suffixes. The same lists drive the Local HTTPS tab's warning while such a
  name is typed in hostname mode, where it holds **generate** back. A refused subject answers 400 with
  fixed copy that follows `kind` (`src/common/refusedSubject.ts`, shared with the tab's own fallback:
  `that name could not be used for a certificate.` for a hostname, `… address …` for an ip), never the
  value itself. `local-https.spec.ts` (run with `QA_MKCERT_EXE` naming a real mkcert) mints a one-word
  certificate with real mkcert and checks it end to end.
- **`nameConstraintsFor(kind, value)` constrains both name types on every call**, because mkcert
  warns (and this code treats it as a failure — see below) when a name-constrained CA ends up
  covering only one type: a half-constrained CA "looks protected" while not being. An IPv4 subject
  repeats the literal as a DNS entry alongside its own `/32`; IPv6 can't use that trick (mkcert's
  DNS-name regex rejects `:` and `[`), so it uses the RFC 2606 reserved `invalid` TLD paired with a
  `/128`; a hostname subject permits only `0.0.0.0/32` on the IP side, excluding every real address.
- **`removeCaRoot()` runs unconditionally before every spawn.** mkcert only reads `-name-constraints`
  and `-ca-name` when the CA is *created* — an existing `CAROOT` silently keeps whatever constraints
  it was minted with otherwise, so a regenerate for a different subject would produce a leaf **outside
  the old CA's permitted subtree**, which a browser rejects with no explanation. The cost is a fresh
  CA — and a fresh CA-root download/re-trust — on every regenerate; that is already the flow and is
  visible, not silent.
- **`ensureCaRootDir()` runs on POSIX, just before the spawn, tightening the CAROOT directory to
  `0700`.** mkcert itself creates `CAROOT` at `0755` (`os.MkdirAll(CAROOT, 0755)`) — world-readable and
  world-executable — so without this, confidentiality of `rootCA-key.pem` rests entirely on mkcert's
  own `0400` file write, with nothing in this app's own code behind it. Skipped on Windows, where
  `CAROOT` already resolves to the per-user directory §28.2 describes and Windows ignores the Unix mode
  argument entirely regardless.
- **The leaf key is `chmod`'d `0600` on POSIX**, after mkcert exits successfully and before the
  half-constrained-CA check below — the key has already been written by that point regardless of what
  the constraints turned out to cover, so a rejection must not skip the permission fix. Windows skips
  this chmod entirely: see §28.2 for why the file mode does nothing there.
- **A `Warning:` line in mkcert's stderr on an otherwise exit-0 run is treated as a failure**, not a
  success with a note. mkcert warns rather than fails when a name-constrained CA ends up half-covered
  — exactly the spec's worst case — so an exit code alone is not enough to report `ready`.
- **`getState()` hydrates `subject`/`kind`/`notAfter` from the leaf certificate's own
  `subjectAltName`** (via Node's builtin `X509Certificate`) rather than a sidecar record that could
  disagree with the certificate it describes. This matters across a restart: without it, a fresh
  process has no in-memory state, `subject`/`kind` come back `undefined` forever, the panel's
  DHCP-moved and expiry notices can never fire, and a "regenerate" click has no remembered `kind` to
  default to — silently switching a hostname certificate to an IP one. In-memory state from a
  `generate()` this process actually ran still wins when present. An IPv6 SAN is re-normalized through
  the WHATWG `URL` host parser (RFC 5952 compression) because `X509Certificate.subjectAltName` renders
  IPv6 fully expanded, and a naive round-trip would silently change the stored form on every restart.
  `getState()` and `caRootPem()` both back plain GET routes and never throw: a missing, empty, or
  unparseable file is an ordinary state, not a 500.
- **`revoke()` deletes the CA and the leaf together — this is the most destructive action in the
  feature.** It deletes the CA that every device on the network has already been told to trust, with
  no partial form; a subsequent `generate()` mints an entirely new CA that has to be downloaded and
  installed on every one of those devices again.

### 28.2 `certPaths` and the Windows CAROOT reasoning

`src/server/tls/certPaths.ts`'s `resolveCertPaths({ platform, dataRoot, localAppData, home })` decides
where the CA and the leaf certificate/key live, and the two platforms are **not** the same shape:

- **POSIX:** both the CA (`<dataRoot>/tls/ca`) and the leaf (`<dataRoot>/tls/{cert,key}.pem`) live
  under the data root, and mkcert's `0400` on the CA key means what it says there. (This layout was
  also chosen so a container's leaf would survive a `docker rm` on the `/data` volume; Local HTTPS has
  since been made host-only, 2026-09-30, so no container generates one.) mkcert creates the `CAROOT` **directory** itself at a looser `0755`, though, so
  `CertService.generate()` additionally calls `ensureCaRootDir()` (§28.1) just before spawning, to
  tighten it to `0700` — the same defense-in-depth reasoning already applied to the leaf key, extended
  to the directory that would otherwise be the one thing standing between "readable" and "not" for the
  CA key on a multi-user POSIX box.
- **Windows: all TLS material moves to a per-user directory of its own**
  (`%LOCALAPPDATA%\WsScrcpyWeb-tls\...`, beside the app folder, not inside it), **never** the shared data root
  (`C:\ProgramData\WsScrcpyWeb` in production). The reason is a measured ACL, not a guess: that data
  root grants `BUILTIN\Users` — every local account on the machine — `ReadAndExecute` by inheritance.
  Combined with the fact that Go maps a POSIX file mode to only the Windows read-only **attribute**
  and sets **no ACL at all**, a CAROOT under `ProgramData` would mean the CA private key is readable
  by any account on the box, and whoever reads it can mint a certificate for any name and have it
  trusted by every device that installed that CA. **Confidentiality on Windows comes from the
  directory's ACL, not the file mode** — a per-user AppData directory's inherited ACL already is that
  restriction, which is why the leaf key gets the identical per-user treatment (§28.1's `chmod`
  is POSIX-only for exactly this reason: it would be decorative on Windows).
- **Why its own folder (since 2026-09-27).** Until then the home was `%LOCALAPPDATA%\WsScrcpyWeb\tls`,
  inside the folder a per-user Velopack install owns, and that install's uninstall removes the folder:
  a reinstall would have destroyed the CA every device was told to trust. `migrateLegacyTlsHome`
  moves an existing home once, at boot (`Config`) and again before any generate (`createCertService`),
  as a single directory rename with `atomicFile`'s bounded retry against a scanner holding a file. It
  only ever moves into a home that is ABSENT or holds no files (an empty one, from an interrupted start
  or made by hand, is removed first, or it would strand the CA). When the new home has any file in it,
  both are left alone and it is logged, because the new one is newer or deliberate. A move that fails is logged and leaves the old home in place; HTTPS then
  reads as "no certificate yet" until a later start moves it or a certificate is regenerated. After a
  move, the old parent `%LOCALAPPDATA%\WsScrcpyWeb` is removed if it is a real directory that is now
  empty (item 154): on a Program Files install the TLS home was all it held. The removal is
  non-recursive, so a per-user install, where that folder IS the install and holds files, is refused
  with `ENOTEMPTY`. A junction or symlink there is never removed, because Windows deletes a junction
  whatever its target holds, and a relocated install would lose its path. A refusal never turns a
  successful move into a failure.
- `resolveCertPaths` refuses a non-absolute `dataRoot`, and on Windows specifically refuses a resolved
  CAROOT that would land under `dataRoot` — a containment guard, case-insensitive and
  segment-bounded (so `C:\Data2` is correctly not "under" `C:\Data`).
- `createCertService.ts`'s `buildCertService()` supplies the real inputs
  (`resolveDataRoot(process.env, platform)`, `process.env.LOCALAPPDATA` / `HOME`/`USERPROFILE`) and
  throws **at first use**, not at boot, if no data root is resolvable — TLS storage cannot have a home
  without one, and failing loudly beats silently writing somewhere wrong.

### 28.3 `httpExposure` and the loopback exemption

`src/server/tls/httpExposure.ts` defines `HttpExposure = 'open' | 'httpsOnly' | 'redirect'`,
persisted under `HTTP_EXPOSURE_KEY` (`'httpExposure'`) in the same `app_settings` store as other
non-`config.json` settings, plus the pure decision function
`decideHttpRequest(mode, isLoopback): 'serve' | 'refuse' | 'redirect'`.

**Loopback is exempt from every mode, unconditionally, and that exemption is the entire point of the
design.** Without it, a certificate that goes bad — expired, an IP moved under DHCP, `CAROOT` wiped by
a container recreate — would remove the only route back to the Settings page that could turn the mode
off again, and recovery becomes hand-editing `config.json` and restarting. The same exemption keeps
`GET /api/whoami` answering over loopback HTTP for the Control Menu integration. An unrecognized mode
— a hand-edited or newer-version database row — also serves, for the identical reason: the stored
value can never brick access in either direction.

`src/server/services/HttpServer.ts`'s `createHttpRequestHandler` consults this **only when
`!serverIsTls`** — exposure modes govern the plain-HTTP listener alone. Applying them to the HTTPS
listener itself would be meaningless (a TLS caller already has HTTPS) or an outright lockout (421-ing
the one listener a client actually reached over the right protocol). If no HTTPS listener is actually
bound right now — checked via `getHttpsListenerStatus()`, covered below, not merely "does
`config.json` list a secure entry" — every mode serves regardless of setting, because `'refuse'` would
421 the only listener that exists and `'redirect'` would point at a certificate nothing is listening
on. A `'redirect'` decision builds its `Location` header by running the request's `Host` through
`isHostAllowed` — **the same allowlist check the request gate already applies**, not a second,
independently written one — which is what closes a spoofed-`Host` open redirect: the redirect target
and the Host policy can never quietly disagree. The response is `302` (not `301`, so a browser never
caches the redirect past the user turning the mode back off) with `Cache-Control: no-store`.

`GET /api/tls/state` reports the same listener truth the request handler acts on, through a small
`httpsListener: { bound, port?, reason? }` field (`TlsApi.ts`'s `buildHttpsListenerField`, a pure
function over `getHttpsListenerStatus()` plus two `Config` facts) — rather than only "does a
certificate exist on disk." When nothing is bound, exactly one of four reasons explains why, in this
priority order:

| `reason` | Means | Priority |
|---|---|---|
| `bind-failed` | A secure entry was configured and the listener broke (port already in use, etc.) | Highest — a secure entry genuinely *was* going to exist |
| `config-override` | An advanced `server` array in `config.json` bypasses the generated entry entirely | |
| `port-collision` | `httpsPort` equals the plain-HTTP port, so `Config.buildServers` skipped the entry | |
| `restart-required` | A usable certificate exists on disk; nothing else explains the gap — the listener set is built once at boot and simply has not picked it up yet | Lowest — the ordinary case |

No `reason` at all (and `bound: false`) means no certificate exists and none of the above applies.
`/state` also always returns a separate top-level `httpsPort` — the **configured** port,
post-`sanitizeHttpsPort`, used for the panel's port-field prefill — which is independent of
`httpsListener.port` (present only when actually bound, and can differ for an ephemeral `port: 0`
entry).

**`reason: 'restart-required'` can also appear ALONGSIDE `bound: true` — `bound` is a fact about the
socket, not a claim that it is serving the current certificate.** The HTTPS listener is created once,
at boot, from whatever leaf `Config.servers` held then; `generate()` later replaces the leaf **file** on
disk, but the already-bound listener keeps serving the **old, in-memory** material until a restart.
Without this, a regenerate looked identical to success: the socket was genuinely `bound: true`, so the
panel reported "streaming already works" while the listener kept serving the old leaf — signed by the
CA `generate()` had just deleted. The fix compares two independently-captured fingerprints
(`X509Certificate#fingerprint256`): `HttpServer` records the fingerprint of the PEM content it actually
handed to `https.createServer` at bind time (`getHttpsListenerStatus().leafFingerprint`), and
`CertService.currentLeafFingerprint()` re-reads whatever leaf is on disk **right now**. A mismatch adds
`reason: 'restart-required'` without flipping `bound` to `false`. **Deliberately not part of
`CertState`** — it exists only as a comparison input for this one check, not a field the panel's JSON
otherwise carries. With either fingerprint unavailable (a listener from before this fix, or an
unparseable leaf), nothing is claimed either way — fail-safe, the same direction every other unknown in
this feature defaults to.

**`POST /api/tls/generate` returns the identical `httpsListener` field, built the same way, on
success.** The panel never re-fetches `/state` after a generate, so this is the only response it reads
that could tell it the listener is not live yet — the standing rule this branch settled on is that any
field the panel branches on must be present on every response that could change what it should show,
not just the endpoint the requirement happened to be filed against.

`src/app/client/settings/tabs/ServerTab.ts`'s `listenerStatusNotice()` renders exactly these four
reasons as four distinct messages, replacing an earlier unconditional "streaming already works" the
moment a certificate existed on disk — which was false in all four of these states, and whose only
offered remedy at the time (regenerate) is actively harmful there: it deletes a CA that may already be
installed on other devices, and the certificate was never the actual problem in any of the four.

**The exposure radios themselves are gated on the same field, not on the certificate merely
existing.** `httpsOnly` and `redirect` are disabled client-side until `httpsListener.bound === true`;
a certificate that exists but has no bound listener (any of the four states above — most commonly
right after a `generate`, before the required restart) must not let the user narrow plain HTTP toward
an HTTPS listener that is not actually running yet, which would be a lockout with no HTTPS to fall
back to. The save handler re-checks the same condition rather than trusting the disabled attribute
alone, in case a stale click was queued before the panel's last state refresh.

### 28.4 Installing mkcert: on-demand fetch and the attested-manifest gate

mkcert is fetched **on first use**, not at boot: its `DependencyDefinition`
(`src/server/DependencyDefinitions.ts`) carries `deferInstall: true`, which
`DependencyManager.autoInstallMissing()` checks and skips — a user who never opens the Local HTTPS
panel never downloads the ~4.5 MB binary.

Since 0.5.1 the user installs it: while it is missing, `DependencyManager.resolveStatus` reports it
`not-installed` (`DependencyStatus.NotInstalled`, decided on the server from `checkInstalled` finding
nothing for a `deferInstall` dependency; a latest-version lookup the upstream REFUSED with an HTTP status,
such as api.github.com's rate limit, leaves it there rather than in `Error`, while any other failure,
above all an answer the definition refuses such as an unexpected mkcert release tag (smoke 21.12), is
`Error` with its message, as before), and the Dependencies panel shows **Not installed** with an **install** button that calls
the same `POST /api/dependencies/mkcert/update` the update button uses. A failed install reads `Error`, with
the button kept as the retry. The Local HTTPS panel reads `GET /api/dependencies` beside `/api/tls/state`:
while mkcert is not installed, **generate** and the subject controls (the ip/hostname radios, the subject
box and its **▾** address list) are disabled, and the very first element of the Local HTTPS tab, above its (visually hidden, since 0.5.5) heading and its three boxes, is an orange boxed callout (`.settings-callout`: the Dependencies card's border, radius, padding and background, the last from `--settings-card-bg` since 0.5.5, in `--warning-color`): `install mkcert from the dependencies tab to generate a certificate, which is what turns https on. until then, the certificate controls below are unavailable; the other settings on this tab still work.` (a callout above the heading since after 0.5.3; in 0.5.3 a line under the heading; until then a line under the certificate controls). Its **dependencies tab** is a `<button>` styled as a link (`.settings-inline-link`: bold, underlined, a focus ring), which switches the dialog to the Dependencies tab through the optional `TabContext.showTab`. The note names only the certificate controls because they are all mkcert gates. The exposure modes, revoke and the CA download need no mkcert and are left
alone; the https port is on the Server tab since after 0.5.3, gated on mkcert AND a certificate (§27.4). A successful install bubbles `ws-dependency-installed` from the panel to the Settings dialog, which has
the Local HTTPS tab re-read mkcert, so generate enables without a reopen, and the Server tab re-read its https port's gate. When the panel cannot tell (the read
failed, was refused, or does not name mkcert) it fails open: generate stays enabled.

`createCertService.ts`'s `ensureMkcertInstalled(exe)` stays as the server-side backstop: called from the
injected `run` right before every mkcert spawn, it installs a missing binary through the same attested path,
so a `POST /api/tls/generate` that arrives without the panel's gate (an API caller, qa-harness Arc 5, a
panel that failed open) still works, and the only cost on every call after the first is one
`fs.existsSync` check. It goes through `getDependencyManager()`'s process-wide singleton — the same
instance `index.ts`'s boot sequence and `DependencyApi` use — so an on-demand install here is visible
to the Dependencies tab immediately, rather than tracked by a second manager the panel never sees.

**It installs the fork's LATEST release** (`checkLatest` → `api.github.com/…/releases/latest`), with
no pinned version and no fallback. A fallback tag could not be verified anyway: the attestation lookup
below is `api.github.com` too, so a refused version lookup would be refused again one step later. The
tag must be plain `vX.Y.Z` with no leading zeros (the same rule the fork's release workflow enforces), or
it is refused before it reaches a URL. The retired `-bt.N` numbering is refused too: every such tag was
deleted on 2026-09-27 and the fork can no longer publish one. The filter only keeps odd tags out; which
tag is trusted is decided by the signer identity below, which names the exact tag.

**The install verifies in two stages, in this order, because checking the binary against a manifest
from the same release never proved authenticity — only that the download was not corrupted in
transit.** A tampered GitHub release could alter the binary and its manifest together, so:

1. **Fetch `mkcert-<tag>-SHA256SUMS.txt` and check the manifest's own build provenance** —
   `src/server/mkcertProvenance.ts` — **before the platform binary is downloaded at all.** GitHub is
   asked for every attestation of the manifest's SHA-256 (`/repos/bilbospocketses/mkcert/attestations/sha256:<digest>`),
   and one must pass the Sigstore verifier (`@sigstore/verify`, given a trusted root fetched by
   `@sigstore/tuf`) against the Sigstore public-good trust root, with the certificate
   issued to `https://token.actions.githubusercontent.com` for exactly
   `https://github.com/bilbospocketses/mkcert/.github/workflows/release.yml@refs/tags/<tag>`, and be an
   in-toto SLSA provenance statement naming this manifest's release name and digest. That identity is
   what this app's source pins now: a stolen upload token can replace release assets, but it cannot get
   the fork's own release workflow to sign them.
2. **Only once the manifest passes that check, download the platform binary and verify it against the
   now-trusted manifest.**

Four details of step 1 are load-bearing:

- **A bundle carrying a `messageSignature` as well as a `dsseEnvelope` is refused before verification.**
  sigstore-js verifies the message signature in preference when both are present, while the statement
  check reads the envelope. Such a bundle would fail today anyway, because no artifact is passed to
  `verify`, but that is an accident of the call shape rather than a guard.

- **The identity is an anchored, escaped regex.** sigstore-js tests the SAN with `san.match(pattern)`,
  which is unanchored, so a bare URL would also accept a longer tag, a look-alike repo (`mkcert-evil`)
  or `githubXcom`. `mkcertSignerIdentityPattern()` builds `^…$` with every metacharacter escaped.
- **It is pinned to the exact tag, not `refs/tags/v*`.** One release's genuine attestation cannot vouch
  for a manifest that claims to belong to another.
- **A verified signature is not enough on its own.** The statement's `subject[]` must name this
  manifest's digest; otherwise a genuine attestation for some other file would pass. The test suite
  proves this with the real v0.1.0 manifest and attestation, committed as fixtures under
  `src/server/__tests__/fixtures/`: an edited manifest under the genuine bundle is refused, and so is
  the genuine bundle for a different tag.

**Each refusal test names the layer that refused and asserts that every other layer passed.** The real-
crypto tests wrap the production verifier and record what each call concluded, so a refusal is pinned
to one cause rather than inferred from its message: the edited manifest is refused while the signature
layer PASSED (so the digest-coverage check is the only thing that refused it), the other tag is refused
by the verifier with `UNTRUSTED_SIGNER_ERROR`, and an edited signed payload with `TLOG_BODY_ERROR`. The
statement checks (`_type`, `predicateType`, `payloadType`, release name) each have a variant that
changes one field of the genuine statement and is refused after a stubbed signature layer passed. This
is the evidence a mutation run would give, stated as an assertion that holds on every run.

**Network.** An install now reaches `tuf-repo-cdn.sigstore.dev`, for the Sigstore trust root, in
addition to `api.github.com` and `github.com`. The TUF metadata is cached in `<dependencies>/.sigstore`
rather than in the library's default under the running user's home, which for the Windows service is the
SYSTEM profile. Every verify refreshes it; that refresh is how a rotated Fulcio or Rekor key reaches
an installed app. The test suite alone uses the trust root the library ships (`tufForceCache`), so CI
needs no network. The Sigstore packages are loaded on demand, so a server that never installs mkcert
never loads them. Only the three that verify ship (`@sigstore/bundle`, `@sigstore/tuf`,
`@sigstore/verify`), wired the way the `sigstore` umbrella's own `verify` wires them. The umbrella also
brings a signing stack and its HTTP client, which this app never calls. Dropping it took the production
dependency tree from 55 packages to 19 (36 removed, none added) and from 94.4 MB to 87.0 MB, measured on
`npm ci --omit=dev` trees built from the before and after lockfiles on 2026-09-27.

**The two failure families are deliberately worded differently.** "No attestation this app can
verify" / "no build-provenance attestation exists" means the release itself is suspect. "The binary does
not match the manifest" means a bad download or a same-release tamper. Both are fail-closed: a missing
manifest entry, a failed fetch, an unverifiable attestation or a mismatch refuse the install outright,
with no warn-and-continue path, before anything is placed where `resolveMkcertExe` would find it.

**This replaced a pinned manifest digest on 2026-09-27.** Before that, `MKCERT_SHA256SUMS_PIN` held
v1.4.4-bt.2's manifest digest in source, and attestation was checked only out of band, by whoever set
the pin. The user moved mkcert to "latest", and a digest pin cannot follow a release that does not
exist yet, so the pinned anchor became an identity instead of a hash. The reasons once given against
runtime verification did not survive: the Sigstore verifier is an npm dependency shipped with the app,
not a PATH-resolved binary, so no host binary is involved. Releases v0.1.30-beta.130 to .137
carry the old pin, so they refuse any mkcert release other than v1.4.4-bt.2.

**Status follows the fork across its version reset.** The fork restarted its numbering at v0.1.0 after
v1.4.4-bt.2. `latestIsAuthoritative` on the definition makes `resolveStatus` compare by identity, so an
installed `1.4.4-bt.2` reports *update available* against `v0.1.0` rather than "newer than latest,
staying put". The installed-version regex still reads the `-bt.N` suffix for exactly this reason, even
though releases no longer carry it: an installed bt.2 binary does, and reading it is what offers that
machine the update.

### 28.5 The four mkcert invocation requirements

`CertService.generate()` enforces all four of these itself, in one place, rather than at a call site —
they come from the fork's own item-1 review (see the design spec §2b for the full writeup):

1. **`-cert-file` / `-key-file` as absolute paths.** mkcert's leaf output defaults to the spawned
   process's working directory, not `CAROOT` — a relative path would write wherever the process
   happened to be launched from. `certPaths` always returns absolute paths, so this is satisfied by
   construction rather than checked.
2. **`CAROOT` set to a per-user directory, never a shared one.** See §28.2 — this is the control that
   actually protects the CA key on Windows, since the file mode does not.
3. **Validate the subject before spawning.** The fork's own PR #2 already fixed the argument-controlled
   path escape (`F3`, upstream) this guards against, so validating here is now defense in depth rather
   than the only thing standing between an argument and an arbitrary write on disk — but it reverts to
   load-bearing the instant this app ever falls back to an unpatched upstream `mkcert` binary.
4. **`TRUST_STORES=none` in the spawn environment.** Also already fixed in the fork (`F5`: a stray
   `JAVA_HOME` in the host environment made every run exec `keytool` and die on its failure), kept for
   the same reason as #3 — it costs nothing and removes a host-environment dependency entirely.

**Requirements 3 and 4 are "defense in depth" only because this app vendors its own patched fork.** A
reader who ever swaps in a stock upstream `mkcert` binary must treat both as load-bearing again, not
optional.

### 28.6 Restart semantics, and why they are not symmetric

Two controls have opposite truths, and each one's copy is written to match it rather than a single
generic "may require a restart":

- **Exposure mode (`POST /api/tls/exposure`) needs NO restart.** It writes straight to the database,
  and `HttpServer.ts` re-reads that key fresh on every plain-HTTP request — there is no cache to
  invalidate and no listener to rebind. A mode change takes effect on the very next request.
- **Enabling HTTPS for the first time, regenerating the certificate, and changing the HTTPS port
  (the Server tab's staged `httpsPort`, or `POST /api/tls/https-port`) all DO need a restart.** The listener set (the module-level `buildServerList()` in `Config.ts`, deliberately NOT the private
  static `Config.buildServers` that calls it) is
  built once at boot with no in-process rebind, so a certificate that did not exist at boot, or a port
  that has changed, is simply not reflected until the process restarts. Both port paths schedule a
  restart through the same exit-75 marker path `webPort` already uses, and a batch moving both ports
  schedules one. The Server tab says so under its two port rows: `changing either port restarts the
  server; any active streams will drop.`

  **This claim is now enforced, not merely stated (NF-1).** A regenerate used to look identical to
  success: the bound listener is a genuinely live socket, so `httpsListener.bound` stayed `true` while
  it quietly kept serving the **old** leaf on disk — signed by the CA `generate()` had just deleted, and
  invisible to anyone reading `bound` alone. `HttpServer` and `CertService` now each independently
  fingerprint the leaf they see (§28.3), and a mismatch reports `restart-required` even while `bound`
  stays `true` — a bound-but-stale listener is treated the same as any other case this table already
  covers, not as a fifth, silent state.

The two HTTP/HTTPS ports are independent, with independent defaults (the module-level `DEFAULT_HTTPS_PORT = 8443`
in `Config.ts`): setting the HTTP port to `80` never moves HTTPS, and setting the HTTPS port never moves HTTP.
If the two are ever set to the same value, `Config.buildServers` skips the HTTPS entry for that boot
rather than erroring. While a certificate exists, Settings no longer lets them meet: the Server tab
refuses either port on the other's value (`the http and https ports must differ.`), and
`POST /api/settings/batch` and `PATCH /api/config` refuse such a change with 409 before anything is
applied (`portCollision.ts`). Without a certificate there is no https listener, so they are allowed to
meet (an http port of 8443, the https default, is accepted). A hand-edited `config.json`, or
`POST /api/tls/https-port`, which does not check the http port, can still set them equal, and the
boot-time skip covers that.

A present-but-broken certificate can never stop the app from booting. `Config.ts`'s
`readCertMaterial` validates **content**, not just readability: `tls.createSecureContext({cert, key})`
(the same construction `https.createServer` performs internally) plus an explicit
`X509Certificate#checkPrivateKey` cross-check — `createSecureContext` alone does not catch a
cross-algorithm mismatch (an RSA cert paired with an EC key, or the reverse), which would otherwise
bind a listener that accepts a TLS connection and then fails every handshake. Any failure here
degrades to HTTP-only, logged, never a crash.

### 28.7 TLS 1.3 only

Every HTTPS listener the app makes accepts TLS 1.3 and nothing older. `HttpServer.start()` holds the
one `https.createServer` call in the app, and it passes each secure entry's options through
`tls13OnlyOptions` (`src/server/tls/tls13Only.ts`), which sets `minVersion` and `maxVersion` to
`TLSv1.3`. That covers the generated Local HTTPS entry and a hand-written `server[]` entry alike. A
client that knows only TLS 1.2 is refused during the handshake with a `protocol_version` alert; the
browser shows its own connection error, and the server logs nothing. Any other client of this port,
`curl` included, has to speak TLS 1.3 too. The plain-HTTP listener is unchanged, and a reverse proxy in
front of the app has its own TLS settings.

A device from before TLS 1.3 needs a newer browser, or **plain http exposure** (Settings → Local HTTPS)
left on **open**, which lets it reach the app over plain HTTP but not play video from another machine,
because that still needs HTTPS.

Four options of a `server[]` entry can ask for an older version. None is honored, and none stops the
boot:

| Option | What it would do if passed on | What happens |
|---|---|---|
| `minVersion` below `TLSv1.3` | bring TLS 1.2 back | ignored |
| `maxVersion` below `TLSv1.3` | leave a listener that refuses every client | ignored |
| `secureProtocol` | make `https.createServer` throw, which ends the boot | ignored |
| `secureOptions` with `SSL_OP_NO_TLSv1_3` | leave a listener that refuses every client | that bit is cleared, the others are kept |

The log then has one WARN for the entry: `HTTPS listener on port 443 accepts TLS 1.3 only. Ignored from
its config.json entry: minVersion "TLSv1.2".` An entry that already says `TLSv1.3` logs nothing. A
`secureOptions` that is not a whole number of 0 or more, or a string holding one, is ignored and named in
the same WARN. The entry's other options are passed on as they are. TLS 1.2 suite names in `ciphers` have no effect on a
TLS 1.3 connection, which keeps its default suites; a `sigalgs` or `ecdhCurve` that names nothing TLS 1.3
can use still leaves a listener that refuses every client.

### 28.8 Key Files

| File | Purpose |
|---|---|
| `src/server/tls/CertService.ts` | Certificate lifecycle (`generate`, `getState`, `caRootPem`, `revoke`); subject validation, name-constraint construction, leaf-subject hydration, the POSIX `ensureCaRootDir`/`chmod` defense-in-depth pair, `currentLeafFingerprint()` |
| `src/server/tls/certPaths.ts` | `resolveCertPaths` — POSIX vs. per-user-Windows CAROOT/leaf placement, the containment guard |
| `src/server/tls/createCertService.ts` | The composition root: binds `CertServiceDeps` to real `fs`/`child_process`; memoized `getCertService()`; `ensureMkcertInstalled()`, the server-side backstop that installs a missing mkcert before a generate (the UI installs it from the Dependencies tab since 0.5.1) |
| `src/server/tls/httpExposure.ts` | `HttpExposure`, `HTTP_EXPOSURE_KEY`, the pure `decideHttpRequest` decision function |
| `src/server/tls/tls13Only.ts` | `tls13OnlyOptions` — a listener's options with the version held to TLS 1.3, and the entry's options it ignored (§28.7) |
| `src/server/api/TlsApi.ts` | The `/api/tls/*` routes: reads admin-gated, writes operator-gated (item 153), and every route refused with 409 in a container, reads included (§26.5); CA-root rate limiting; the hostname-only `allowedHosts` auto-add (issue #691); `buildHttpsListenerField`'s `httpsListener` contract on `/state` and `/generate`, including the stale-leaf `restart-required` case |
| `src/server/network/candidateLanIps.ts` | RFC1918 LAN-IP candidates for the subject picker, excluding CGNAT (`100.64.0.0/10`) and link-local |
| `src/server/services/HttpServer.ts` | Exposure enforcement on the plain-HTTP listener, the listen-error handler, `getHttpsListenerStatus`, the bound leaf's `leafFingerprint` capture |
| `src/server/Config.ts` | `buildServerList`, `readCertMaterial`, `sanitizeHttpsPort` / `validateHttpsPortInput` / `setHttpsPort`, `DEFAULT_HTTPS_PORT` |
| `src/server/DependencyDefinitions.ts` | The `mkcert` dependency definition (`bilbospocketses/mkcert` fork, `deferInstall: true`); `mkcertExeName` / `mkcertAssetName` / `mkcertChecksumsUrl`; `latestIsAuthoritative` |
| `src/server/mkcertProvenance.ts` | The attested-manifest gate: fetch GitHub's attestations for the manifest digest, verify them (`createSigstoreVerifier`: `@sigstore/tuf` + `@sigstore/verify`) against the tag-pinned release-workflow identity, and check the statement names the manifest |
| `tests/e2e/support/githubRefusal.ts` | The e2e refused-lookup rule as a pure function (`isExcusableNullLatest(dep, seqBefore)`), used by row 9.4 on a host and unit-tested in `tests/unit/githubRefusal.test.ts` so the refused branch runs on every build. It excuses a null Latest only for a GitHub-backed dependency whose own `latestLookup` was refused with 403 or 429 by a lookup newer than the one read before the press. The `/rate_limit` re-query it replaced (`githubQuota.ts`, deleted 2026-10-06) raced the hourly reset. The container rows 20.9 and 1.9 excuse nothing since a container stopped listing mkcert (2026-10-01) |
| `src/server/DependencyManager.ts` | `installMkcert()` — the install handler; `fetchAttestedMkcertManifest()` (manifest provenance, via `mkcertProvenance.ts`) and `verifyMkcertBinaryAgainstManifest()` (binary-vs-manifest), reusing `parseSha256Sums`/`verifySha256` |
| `src/app/client/settings/tabs/LocalHttpsTab.ts` | The Settings → Local HTTPS tab (`buildLocalHttpsTab`) and its panel; the mkcert callout above the heading and its link to Dependencies; `listenerStatusNotice()`; the exposure-radio gate on `httpsListener.bound`; `TLS_CERT_CHANGED_EVENT`; `buildLocalHttpsContainerNote()`, the reverse-proxy note a container shows instead; `LOCAL_HTTPS_TAB_ID`, the tab id the Server tab's https-port note links to (0.5.9) |
| `src/app/client/settings/tabs/ServerTab.ts` | The http and https port rows (after 0.5.3): the https port's gate on mkcert and a certificate (`refreshServerHttps`), the inline collision refusal, the restart note under both rows (warning style, `settings-status-warning`, since 0.5.9), `subPrivilegedPortNotice()`; the https port's gate note links **mkcert** to Dependencies and **generate** to Local HTTPS (`HTTPS_PORT_GATE_NOTE_PARTS`, `data-https-port-gate-link`, 0.5.9) |
| `src/server/api/SettingsBatchApi.ts` | The `httpsPort` batch id: validation, the container refusal, the 409 for equal ports, the single restart (§27.4) |
| `docs/superpowers/specs/2026-09-18-local-https-design.md` | The full design as of 2026-09-18: measured facts, rejected alternatives, the UI notification table. §28.4, §28.2 and §28's route list supersede its mkcert pin, its Windows TLS path and its token-gated CA download |
