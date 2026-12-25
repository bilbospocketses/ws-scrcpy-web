// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../../../common/Action';
import type { ProbeResult } from '../../../../common/ProbeResult';
import { trackStreams } from '../../../../testSupport/runningStreams';
import { waitFor } from '../../../../testSupport/waitFor';
import type GoogDeviceDescriptor from '../../../../types/GoogDeviceDescriptor';
import type { ParamsStreamScrcpy } from '../../../../types/ParamsStreamScrcpy';
import { settingsService } from '../../../client/SettingsService';
import type { BasePlayer } from '../../../player/BasePlayer';
import { WebCodecsPlayer } from '../../../player/WebCodecsPlayer';

/**
 * Issue 1028: what the config-stream dialog saves must come back when the
 * dialog opens again, and must be what the card's connect button streams with.
 *
 * The settings service, the audio store, the dialog,
 * `DeviceTracker.openConnectModal`, the stream window and the stream client are
 * all real here. Only the edges are replaced: the settings API (an in-memory
 * row per serial, merged per scope as the server does), the device probe, what
 * the browser can decode, the player, the toolbox, and the stream socket, whose
 * URL is what the server would be asked for.
 */

const { probeMock, sockets, undecodable, unanswered, touchCreate, touchRelease, stream } = vi.hoisted(() => ({
    probeMock: vi.fn(),
    sockets: [] as string[],
    undecodable: new Set<string>(),
    /** Codecs the browser gives no answer about. */
    unanswered: new Set<string>(),
    touchCreate: vi.fn(),
    touchRelease: vi.fn(),
    stream: {
        /** The stream the toolbar was built for, as its buttons hold it. */
        client: undefined as { refreshStream(): void } | undefined,
        /** The device kind the toolbar was built for. */
        kind: undefined as string | undefined,
        /** Thrown instead of answering whether the browser decodes a codec. */
        decodeError: undefined as Error | undefined,
        /** The step of building the stream view that throws, if any. */
        breakAt: undefined as string | undefined,
        reach(step: string): void {
            if (this.breakAt === step) throw new Error(`${step} broke`);
        },
    },
}));

vi.mock('../../../client/DeviceProbeClient', () => ({ DeviceProbeClient: { probe: probeMock } }));

vi.mock('../../../ScrcpyDemuxer', () => ({
    ScrcpyDemuxer: class {
        constructor(url: string) {
            stream.reach('socket');
            sockets.push(url);
        }
        onVideoFrame(): void {}
        onAudioFrame(): void {}
        onDeviceMessage(): void {}
        onMetadata(): void {}
        onSessionChange(): void {}
        onDisconnect(): void {}
        sendControl(): void {}
        close(): void {}
    },
}));

vi.mock('../../toolbox/GoogToolBox', () => ({
    GoogToolBox: {
        createToolBox: (_udid: string, _player: unknown, client: { refreshStream(): void }, kind?: string) => {
            stream.reach('toolbox');
            stream.client = client;
            stream.kind = kind;
            const holder = document.createElement('div');
            return { getHolderElement: () => holder, setTakesControl: () => undefined };
        },
    },
}));

vi.mock('../../../interactionHandler/FeaturedInteractionHandler', () => ({
    FeaturedInteractionHandler: class {
        constructor() {
            touchCreate();
        }
        release(): void {
            touchRelease();
        }
        setDpadMode(): void {}
    },
}));

vi.mock('../../../player/webCodecsConfig', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../player/webCodecsConfig')>()),
    probeDecodeSupport: async (codec: string) => {
        if (stream.decodeError) throw stream.decodeError;
        return unanswered.has(codec) ? undefined : !undecodable.has(codec);
    },
}));

import { startStream } from '../../../public/startStream';
import type { StartStreamOptions } from '../../../public/types';
import { ConfigureScrcpy } from '../ConfigureScrcpy';
import { DeviceTracker } from '../DeviceTracker';
import { StreamClientScrcpy } from '../StreamClientScrcpy';

const playerStop = vi.fn();
const ACTIVE = 'data-ws-scrcpy-active';
const UDID = '192.168.1.50:5555';
const SERIAL = 'G4N0TEST';
const AVC = 'c2.android.avc.encoder';
const HEVC = 'c2.android.hevc.encoder';
const VP8 = 'c2.android.vp8.encoder';
const HW_HEVC = 'OMX.Exynos.HEVC.Encoder';
const AV1 = 'c2.android.av1.encoder';
const VP9 = 'c2.android.vp9.encoder';

const PROBE: ProbeResult = {
    width: 1920,
    height: 1080,
    density: 320,
    sdkInt: 30,
    videoEncoders: [AVC, HEVC, VP8],
    audioEncoders: ['c2.android.opus.encoder', 'c2.android.aac.encoder', 'c2.android.flac.encoder'],
};

const descriptor = {
    udid: UDID,
    deviceKind: 'tv',
    state: 'device',
    'ro.build.version.sdk': '30',
    'ro.serialno': SERIAL,
    'ro.product.model': 'AFTKM',
} as unknown as GoogDeviceDescriptor;

type Row = { video?: Record<string, unknown>; audio?: Record<string, unknown> };
let rows: Record<string, Row> = {};

/** While set, a read of the saved settings is answered only once this resolves. */
let settingsGate: Promise<void> | undefined;

async function fakeServer(input: string, init?: RequestInit): Promise<Response> {
    const url = new URL(input, 'http://localhost');
    if (url.pathname !== '/api/settings/device') return new Response('{}', { status: 200 });
    // The server knows the serial of the device on this address (settingsKeyFor).
    const requested = url.searchParams.get('udid') as string;
    const key = requested === UDID ? SERIAL : requested;
    if (init?.method === 'PATCH') rows[key] = { ...rows[key], ...(JSON.parse(init.body as string) as Row) };
    else await settingsGate;
    return new Response(JSON.stringify(rows[key] ?? {}), { status: 200 });
}

/** Hold every read of the saved settings until the returned function is called. */
function holdSettings(): () => void {
    let release = () => {};
    settingsGate = new Promise((resolve) => {
        release = resolve;
    });
    return () => release();
}

/** Forget what this page has read, as a reload does; the server's rows stay. */
function reloadPage(): void {
    document.body.innerHTML = '';
    (settingsService as unknown as { deviceCache: Map<string, unknown> }).deviceCache.clear();
}

/** A device's first record: the server has not read its properties yet. */
const young = {
    ...descriptor,
    deviceKind: undefined,
    'ro.build.version.sdk': '',
    'ro.serialno': '',
    'ro.product.model': '',
} as unknown as GoogDeviceDescriptor;

const withSdk = (sdk: string) => ({ ...descriptor, 'ro.build.version.sdk': sdk }) as unknown as GoogDeviceDescriptor;

function newDialog(device = descriptor, current = () => device): ConfigureScrcpy {
    return new ConfigureScrcpy({ getDescriptorByUdid: current } as never, device, 'AFTKM', {
        action: ACTION.STREAM_SCRCPY,
    } as ParamsStreamScrcpy);
}

const status = () => document.querySelector('.modal-footer .status-text')?.textContent ?? '';

/** Open the dialog and wait until its probe has been answered and applied. */
async function openDialog(): Promise<ConfigureScrcpy> {
    const dialog = newDialog();
    await waitFor(() => expect(status()).toBe('ready'));
    return dialog;
}

async function closeDialog(dialog: ConfigureScrcpy): Promise<void> {
    (dialog as unknown as { close(): void }).close();
    await waitFor(() => expect(document.querySelector('dialog')).toBeNull());
}

function field<T extends HTMLElement>(name: string): T {
    const element = document.querySelector<T>(`dialog [id^="${name}_"]`);
    if (!element) throw new Error(`missing field ${name}`);
    return element;
}

const videoCodec = () => field<HTMLSelectElement>('videoCodec').value;
const encoder = () => field<HTMLSelectElement>('encoderName').value;

function choose(name: string, value: string): void {
    const select = field<HTMLSelectElement>(name);
    select.value = value;
    expect(select.value).toBe(value);
    select.dispatchEvent(new Event('change'));
}

function tick(name: string, checked: boolean): void {
    const box = field<HTMLInputElement>(name);
    box.checked = checked;
    box.dispatchEvent(new Event('change'));
}

const turnAudioOff = () => tick('audioEnabled', false);
const turnAudioOn = () => tick('audioEnabled', true);

/** The audio group as it stands: enabled, source, codec. */
const audioChoice = () => [
    field<HTMLInputElement>('audioEnabled').checked,
    field<HTMLSelectElement>('audioSource').value,
    field<HTMLSelectElement>('audioCodec').value,
];

/** Every field of the dialog, by id, with whether it can be edited. */
function formState(): Record<string, unknown> {
    const fields = document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('dialog input, dialog select');
    return Object.fromEntries(
        Array.from(fields, (f) => [f.id, `${f.type === 'checkbox' ? f.checked : f.value}/${f.disabled}`]),
    );
}

/** Like openDialog, also where no player is registered and the status is not `ready`. */
async function openSettled(): Promise<ConfigureScrcpy> {
    const dialog = newDialog();
    await waitFor(() => expect(settingsButton('save')?.disabled).toBe(false));
    return dialog;
}

/** The settings row's buttons by position: save renames itself for a moment after a click. */
function settingsButton(name: 'reset' | 'load' | 'save'): HTMLButtonElement {
    const buttons = document.querySelectorAll<HTMLButtonElement>('.modal-settings button');
    return buttons[['reset', 'load', 'save'].indexOf(name)]!;
}

/** Press the card's connect button: the click handler's own method. */
function pressConnect(device = descriptor, current = () => device): Promise<void> {
    const link = document.createElement('a');
    link.setAttribute('href', `/#!action=stream&udid=${encodeURIComponent(UDID)}&player=webcodecs`);
    const tracker = DeviceTracker.prototype as unknown as {
        openConnectModal(device: GoogDeviceDescriptor, link: HTMLAnchorElement): Promise<void>;
    };
    return tracker.openConnectModal.call({ params: {}, getDescriptorByUdid: current }, device, link);
}

/** What a stream socket's URL asks the server for; h264 and opus go unsaid (applyStreamParams). */
function asked(socketUrl: string): Record<string, unknown> {
    const query = new URL(socketUrl).searchParams;
    return {
        videoCodec: query.get('videoCodec') ?? 'h264',
        encoderName: query.get('videoEncoder'),
        audioEnabled: query.get('audio') === 'true',
        audioSource: query.get('audioSource'),
        audioCodec: query.get('audioCodec') ?? 'opus',
    };
}

/** Press the card's connect button and wait for the stream it opens. */
async function connectFromCard(device = descriptor): Promise<Record<string, unknown>> {
    await pressConnect(device);
    await waitFor(() => expect(sockets).toHaveLength(1));
    return asked(sockets[0]!);
}

/** Keep the next probe unanswered until the returned function is called. */
function holdProbe(): (result: ProbeResult) => void {
    let answer: (result: ProbeResult) => void = () => {};
    probeMock.mockReturnValue(
        new Promise<ProbeResult>((resolve) => {
            answer = resolve;
        }),
    );
    return (result) => answer(result);
}

const videoRow = (codec: string | undefined, encoderName: string | undefined): Record<string, unknown> => ({
    ...(codec === undefined ? {} : { codec }),
    settings: { bitrate: 1048576, maxFps: 30, ...(encoderName === undefined ? {} : { encoderName }) },
    fit: false,
});

let stopStreams = () => {};

beforeEach(() => {
    stopStreams = trackStreams();
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    vi.stubGlobal('fetch', vi.fn(fakeServer));
    vi.spyOn(StreamClientScrcpy, 'getPlayers').mockReturnValue([WebCodecsPlayer]);
    vi.spyOn(StreamClientScrcpy, 'createPlayer').mockImplementation((_name, udid) => {
        let settings = WebCodecsPlayer.loadVideoSettings(udid);
        return {
            getVideoSettings: () => {
                stream.reach('getVideoSettings');
                return settings;
            },
            setVideoSettings: (next: typeof settings) => {
                stream.reach('setVideoSettings');
                settings = next;
            },
            on: () => stream.reach('on'),
            setParent: () => stream.reach('setParent'),
            pause: () => {},
            stop: () => {
                playerStop();
                // A player that was never set up may not stop cleanly either.
                if (stream.breakAt === 'setParent') throw new Error('stop broke');
            },
            getName: () => 'fake',
        } as unknown as BasePlayer;
    });
    rows = {};
    settingsGate = undefined;
    sockets.length = 0;
    undecodable.clear();
    unanswered.clear();
    touchCreate.mockClear();
    touchRelease.mockClear();
    stream.client = undefined;
    stream.decodeError = undefined;
    stream.breakAt = undefined;
    playerStop.mockClear();
    probeMock.mockReset();
    probeMock.mockResolvedValue(PROBE);
    reloadPage();
    settingsService.bindSerial(UDID, SERIAL);
});

afterEach(() => {
    stopStreams();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the config-stream dialog reopens with what was saved', () => {
    it('brings a saved h264 and its encoder back, on the same page and after a reload', async () => {
        const first = await openDialog();
        choose('videoCodec', 'h264');
        settingsButton('save').click();
        await closeDialog(first);

        const second = await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h264', AVC]);
        await closeDialog(second);

        reloadPage();
        await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h264', AVC]);
    });

    it('opens a row 0.5.13 wrote, which has an encoder and no codec, on that encoder', async () => {
        rows[SERIAL] = { video: videoRow(undefined, AVC) };
        await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h264', AVC]);
    });

    it('keeps a saved blank encoder blank', async () => {
        const first = await openDialog();
        choose('videoCodec', 'h264');
        choose('encoderName', '');
        settingsButton('save').click();
        await closeDialog(first);

        await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h264', '']);
    });

    it('keeps a saved blank encoder blank for h265 on a device with a vendor h265 encoder', async () => {
        const vendor = 'c2.mtk.hevc.encoder';
        probeMock.mockResolvedValue({ ...PROBE, videoEncoders: [HEVC, vendor] });
        rows[SERIAL] = { video: videoRow('h265', undefined) };
        await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h265', '']);
    });

    it('falls back to the default codec and an encoder for it when the device lost the saved codec', async () => {
        rows[SERIAL] = { video: videoRow('av1', 'c2.gone.av1.encoder') };
        await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h265', HEVC]);
    });
});

describe('the encoder the dialog picks by itself', () => {
    beforeEach(() => {
        probeMock.mockResolvedValue({ ...PROBE, videoEncoders: [AVC, HEVC, HW_HEVC] });
    });

    it('is the hardware one, even when the software one is listed first', async () => {
        await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h265', HW_HEVC]);

        choose('videoCodec', 'h264');
        choose('videoCodec', 'h265');
        expect(encoder()).toBe(HW_HEVC);
    });

    it('is not used over the software one 0.5.13 saved, until it is chosen in the list and saved', async () => {
        rows[SERIAL] = { video: videoRow(undefined, HEVC) };
        const dialog = await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h265', HEVC]);
        choose('encoderName', HW_HEVC);
        settingsButton('save').click();
        await closeDialog(dialog);
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'h265', encoderName: HW_HEVC });
    });

    it('is the hardware one when the saved encoder is gone from the device', async () => {
        rows[SERIAL] = { video: videoRow('h265', 'OMX.Gone.HEVC.Encoder') };
        await openDialog();
        expect([videoCodec(), encoder()]).toEqual(['h265', HW_HEVC]);
    });
});

describe('the load button', () => {
    it('brings back the saved codec and its encoder', async () => {
        rows[SERIAL] = { video: videoRow('vp8', VP8) };
        await openDialog();
        choose('videoCodec', 'h264');
        settingsButton('load').click();
        expect([videoCodec(), encoder()]).toEqual(['vp8', VP8]);
    });

    it('leaves the chosen codec alone when none was saved', async () => {
        await openDialog();
        choose('videoCodec', 'h264');
        settingsButton('load').click();
        expect(videoCodec()).toBe('h264');
        expect(encoder()).toBe(AVC);
    });

    it('brings back the saved audio settings', async () => {
        rows[SERIAL] = { audio: { enabled: false, source: 'mic', codec: 'aac' } };
        await openDialog();
        const saved = formState();
        turnAudioOn();
        choose('audioSource', 'output');
        choose('audioCodec', 'flac');
        settingsButton('load').click();
        expect(formState()).toEqual(saved);
        expect(audioChoice()).toEqual([false, 'mic', 'aac']);
    });

    it('brings back what was saved since the dialog opened', async () => {
        await openDialog();
        choose('audioSource', 'mic');
        choose('audioCodec', 'aac');
        settingsButton('save').click();
        choose('audioSource', 'output');
        choose('audioCodec', 'flac');
        settingsButton('load').click();
        expect(audioChoice()).toEqual([true, 'mic', 'aac']);
    });

    it('leaves the audio choices alone when none were saved', async () => {
        await openDialog();
        choose('audioCodec', 'flac');
        settingsButton('load').click();
        expect(audioChoice()).toEqual([true, 'output', 'flac']);
    });

    it('brings back a saved max size after fit to screen was ticked over another one', async () => {
        const video = videoRow('h264', AVC);
        rows[SERIAL] = {
            video: { ...video, settings: { ...(video['settings'] as object), bounds: { width: 800, height: 600 } } },
        };
        await openDialog();
        field<HTMLInputElement>('maxWidth').value = '111';
        field<HTMLInputElement>('maxHeight').value = '222';
        tick('fit_to_screen', true);
        settingsButton('load').click();
        expect(field<HTMLInputElement>('maxWidth').value).toBe('800');
        expect(field<HTMLInputElement>('maxHeight').value).toBe('600');
    });
});

describe('the reset button', () => {
    /** A saved row in which every field differs from its default. */
    const changedRow = (): Row => ({
        video: {
            codec: 'vp8',
            settings: {
                bitrate: 1048576,
                maxFps: 42,
                iFrameInterval: 9,
                bounds: { width: 800, height: 600 },
                codecOptions: 'profile:int=1',
                encoderName: VP8,
            },
            fit: true,
            stayAwake: true,
        },
        audio: { enabled: false, source: 'mic', codec: 'aac' },
    });

    /** The whole form of a dialog opened for a device with nothing saved. */
    async function defaultForm(): Promise<Record<string, unknown>> {
        const dialog = await openSettled();
        const state = formState();
        await closeDialog(dialog);
        reloadPage();
        return state;
    }

    it.each([
        ['a registered player', () => [WebCodecsPlayer]],
        ['no player registered', () => []],
    ])('puts every field back to its default and saves nothing, with %s', async (_what, players) => {
        vi.mocked(StreamClientScrcpy.getPlayers).mockReturnValue(players());
        const defaults = await defaultForm();
        rows[SERIAL] = changedRow();
        await openSettled();
        const saved = formState();
        for (const [name, value] of Object.entries(defaults)) {
            // The display is the one field with a single choice.
            if (!name.startsWith('displayId_')) expect(saved[name], name).not.toEqual(value);
        }

        settingsButton('reset').click();
        expect(formState()).toEqual(defaults);
        expect(rows[SERIAL]).toEqual(changedRow());
    });

    it('picks the hardware encoder of the default codec', async () => {
        probeMock.mockResolvedValue({ ...PROBE, videoEncoders: [AVC, HEVC, HW_HEVC] });
        rows[SERIAL] = { video: videoRow('h264', AVC) };
        await openDialog();
        settingsButton('reset').click();
        expect([videoCodec(), encoder()]).toEqual(['h265', HW_HEVC]);
    });

    it('is not undone by a probe that answers after it', async () => {
        const defaults = await defaultForm();
        rows[SERIAL] = changedRow();
        const answer = holdProbe();
        newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        settingsButton('reset').click();
        answer(PROBE);
        await waitFor(() => expect(status()).toBe('ready'));
        expect(formState()).toEqual(defaults);
    });
});

describe('a device whose serial becomes known late', () => {
    const OTHER = 'ZY22OTHER01';
    const saved = (): Row => ({
        video: videoRow('vp8', VP8),
        audio: { enabled: false, source: 'mic', codec: 'aac' },
    });
    const shown = () => [videoCodec(), encoder(), field<HTMLInputElement>('maxFps').value, ...audioChoice()];

    beforeEach(() => {
        settingsService.bindSerial(UDID, '');
        rows[SERIAL] = saved();
    });

    it('opens the dialog on the saved settings, and save keeps them', async () => {
        const release = holdSettings();
        newDialog();
        await waitFor(() => expect(fetch).toHaveBeenCalled());
        settingsService.bindSerial(UDID, SERIAL);
        release();
        await waitFor(() => expect(status()).toBe('ready'));
        expect(shown()).toEqual(['vp8', VP8, '30', false, 'mic', 'aac']);

        settingsButton('save').click();
        expect(rows[SERIAL]?.audio).toEqual(saved().audio);
        expect(rows[SERIAL]?.video).toMatchObject({ codec: 'vp8', settings: { encoderName: VP8, maxFps: 30 } });
    });

    it('streams from the card with the saved settings', async () => {
        const release = holdSettings();
        const pressed = pressConnect();
        await waitFor(() => expect(fetch).toHaveBeenCalled());
        settingsService.bindSerial(UDID, SERIAL);
        release();
        await pressed;
        await waitFor(() => expect(sockets).toHaveLength(1));
        expect(asked(sockets[0]!)).toEqual({
            videoCodec: 'vp8',
            encoderName: VP8,
            audioEnabled: false,
            audioSource: 'mic',
            audioCodec: 'aac',
        });
    });

    it('shows the saved settings when the serial arrives while the device is probed', async () => {
        const answer = holdProbe();
        newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        settingsService.bindSerial(UDID, SERIAL);
        answer(PROBE);
        await waitFor(() => expect(status()).toBe('ready'));
        expect(shown()).toEqual(['vp8', VP8, '30', false, 'mic', 'aac']);
    });

    it('shows another device its own settings when the address passes to it while probing', async () => {
        settingsService.bindSerial(UDID, SERIAL);
        rows[OTHER] = {
            video: videoRow('h264', AVC),
            audio: { enabled: true, source: 'output', codec: 'flac' },
        };
        const answer = holdProbe();
        newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        settingsService.bindSerial(UDID, OTHER);
        answer(PROBE);
        await waitFor(() => expect(status()).toBe('ready'));
        expect(shown()).toEqual(['h264', AVC, '30', true, 'output', 'flac']);
    });

    it('keeps save disabled when the settings for the new serial cannot be read', async () => {
        const answer = holdProbe();
        newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        settingsService.bindSerial(UDID, SERIAL);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('server gone')));
        answer(PROBE);
        await waitFor(() => expect(status()).toBe('probe failed: server gone'));
        expect(settingsButton('save').disabled).toBe(true);
    });

    it('load reads the saved settings of a serial bound since the dialog opened', async () => {
        await openDialog();
        choose('videoCodec', 'h264');
        settingsService.bindSerial(UDID, SERIAL);
        settingsButton('load').click();
        await waitFor(() => expect(videoCodec()).toBe('vp8'));
        expect(shown()).toEqual(['vp8', VP8, '30', false, 'mic', 'aac']);
    });
});

describe('a device whose Android version is not known when the dialog opens', () => {
    const audio = { enabled: true, source: 'playback', codec: 'aac' };
    const box = () => field<HTMLInputElement>('audioEnabled');
    const sources = () => Array.from(field<HTMLSelectElement>('audioSource').options, (o) => o.value);
    const savedAudio = () => {
        rows[SERIAL] = { audio: { ...audio } };
    };

    it('shows and keeps the saved audio once the probe names the version', async () => {
        settingsService.bindSerial(UDID, '');
        probeMock.mockResolvedValue({ ...PROBE, sdkInt: 34 });
        savedAudio();
        const release = holdSettings();
        newDialog(young);
        await waitFor(() => expect(fetch).toHaveBeenCalled());
        settingsService.bindSerial(UDID, SERIAL);
        release();
        await waitFor(() => expect(status()).toBe('ready'));
        expect(audioChoice()).toEqual([true, 'playback', 'aac']);
        expect([box().disabled, box().title]).toEqual([false, '']);
        settingsButton('save').click();
        expect(rows[SERIAL]?.audio).toEqual(audio);
    });

    it('takes the version from the device list when the probe has none', async () => {
        probeMock.mockResolvedValue({ ...PROBE, sdkInt: 0 });
        savedAudio();
        newDialog(young, () => withSdk('32'));
        await waitFor(() => expect(status()).toBe('ready'));
        // 32 and nothing else: older has no audio, newer or unknown has playback.
        expect(sources()).toEqual(['output', 'mic']);
        expect([box().checked, box().disabled, box().title]).toEqual([true, false, '']);
    });

    it('makes no claim about the version while it is unknown', async () => {
        savedAudio();
        const answer = holdProbe();
        newDialog(young);
        await waitFor(() => expect(status()).toBe('probing...'));
        expect([box().checked, box().disabled, box().title]).toEqual([true, false, '']);
        expect(field<HTMLSelectElement>('audioSource').value).toBe('playback');

        answer({ ...PROBE, sdkInt: 29 });
        await waitFor(() => expect(status()).toBe('ready'));
        expect([box().checked, box().disabled]).toEqual([false, true]);
        expect(box().title).toContain('Android 11+ required');
    });

    it('drops the claim again when the version turns out to be new enough', async () => {
        probeMock.mockResolvedValue({ ...PROBE, sdkInt: 34 });
        newDialog(withSdk('29'));
        await waitFor(() => expect(status()).toBe('ready'));
        expect([box().checked, box().disabled, box().title]).toEqual([true, false, '']);
        expect(sources()).toEqual(['output', 'playback', 'mic']);
    });

    it('keeps what the user changed before the version was known', async () => {
        savedAudio();
        const answer = holdProbe();
        newDialog(young);
        await waitFor(() => expect(status()).toBe('probing...'));
        turnAudioOff();
        choose('audioSource', 'mic');
        answer({ ...PROBE, sdkInt: 34 });
        await waitFor(() => expect(status()).toBe('ready'));
        expect(audioChoice()).toEqual([false, 'mic', 'aac']);
        settingsButton('save').click();
        expect(rows[SERIAL]?.audio).toEqual({ enabled: false, source: 'mic', codec: 'aac' });
    });

    it('stays usable when the version is never learned, and stores only what was chosen', async () => {
        probeMock.mockResolvedValue({ ...PROBE, sdkInt: 0 });
        newDialog(young);
        await waitFor(() => expect(status()).toBe('ready'));
        settingsButton('save').click();
        await waitFor(() => expect(rows[SERIAL]?.video).toBeDefined());
        expect(rows[SERIAL]?.audio).toBeUndefined();

        choose('audioCodec', 'aac');
        settingsButton('save').click();
        expect(rows[SERIAL]?.audio).toEqual({ enabled: true, source: 'output', codec: 'aac' });
    });

    it('connects from the dialog with audio, for the server to decide', async () => {
        probeMock.mockResolvedValue({ ...PROBE, sdkInt: 0 });
        savedAudio();
        newDialog(young);
        await waitFor(() => expect(status()).toBe('ready'));
        document.querySelector<HTMLButtonElement>('.modal-footer .connect-btn')!.click();
        await waitFor(() => expect(sockets).toHaveLength(1));
        expect(asked(sockets[0]!)).toMatchObject({ audioEnabled: true, audioSource: 'playback', audioCodec: 'aac' });
    });
});

describe('save keeps the saved audio the device cannot use now, unless the user changes it', () => {
    it.each([
        ['an Android version too old for audio', { sdkInt: 29 }],
        ['no list of audio encoders', { audioEncoders: [] }],
        ['an Android version too old for playback', { sdkInt: 31 }],
    ])('on %s', async (_what, change) => {
        const audio = { enabled: true, source: 'playback', codec: 'aac' };
        rows[SERIAL] = { audio: { ...audio } };
        probeMock.mockResolvedValue({ ...PROBE, sdkInt: 34, ...change });
        await openDialog();
        settingsButton('save').click();
        expect(rows[SERIAL]?.audio).toEqual(audio);
    });

    it('stores the defaults after a reset', async () => {
        rows[SERIAL] = { audio: { enabled: false, source: 'mic', codec: 'aac' } };
        await openDialog();
        settingsButton('reset').click();
        settingsButton('save').click();
        expect(rows[SERIAL]?.audio).toEqual({ enabled: true, source: 'output', codec: 'opus' });
    });
});

describe('settings that cannot be read', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('server gone')));
    });

    it('the dialog says why, keeps save and connect disabled, and closes', async () => {
        const dialog = newDialog();
        await waitFor(() => expect(status()).toContain('server gone'));
        expect(document.querySelector('.modal-footer .status-text')?.classList.contains('status-error')).toBe(true);
        expect(settingsButton('save').disabled).toBe(true);
        expect(document.querySelector<HTMLButtonElement>('.modal-footer .connect-btn')?.disabled).toBe(true);
        expect(probeMock).not.toHaveBeenCalled();
        await closeDialog(dialog);
    });

    it('load tries again, and the dialog then works as usual', async () => {
        newDialog();
        await waitFor(() => expect(status()).toContain('server gone'));
        rows[SERIAL] = { video: videoRow('vp8', VP8), audio: { enabled: false, source: 'mic', codec: 'aac' } };
        settingsButton('load').click();
        await waitFor(() => expect(status()).toBe('load failed: server gone'));

        vi.stubGlobal('fetch', vi.fn(fakeServer));
        settingsButton('load').click();
        await waitFor(() => expect(status()).toBe('ready'));
        expect([videoCodec(), encoder(), ...audioChoice()]).toEqual(['vp8', VP8, false, 'mic', 'aac']);
        expect(settingsButton('save').disabled).toBe(false);
    });

    it('startStream reports it once and leaves nothing on the page', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const onError = vi.fn();
        const onDisconnect = vi.fn();
        const handle = startStream(container, UDID, { codec: 'h264', onError, onDisconnect });
        await waitFor(() => expect(onError).toHaveBeenCalled());
        handle.stop();
        expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('server gone'));
        expect(onDisconnect).not.toHaveBeenCalled();
        expect(container.childElementCount).toBe(0);
        expect(sockets).toHaveLength(0);
    });

    it('startStream stays quiet when it was stopped first', async () => {
        const started = vi.spyOn(StreamClientScrcpy.prototype, 'startStream');
        const container = document.createElement('div');
        const onError = vi.fn();
        startStream(container, UDID, { onError }).stop();
        await started.mock.results[0]!.value;
        expect(onError).not.toHaveBeenCalled();
    });

    it('the card shows it in the stream window, like any stream that fails', async () => {
        await pressConnect();
        const modal = document.querySelector('dialog.connect-modal');
        expect(modal?.querySelector('.connect-modal-error')?.textContent).toBe('stream failed: server gone');
        expect(sockets).toHaveLength(0);
        expect(probeMock).not.toHaveBeenCalled();
    });
});

describe('a dialog whose probe failed', () => {
    it('still shows the saved video and audio values', async () => {
        const video = videoRow('h264', AVC);
        rows[SERIAL] = {
            video: { ...video, fit: true },
            audio: { enabled: false, source: 'mic', codec: 'aac' },
        };
        probeMock.mockRejectedValue(new Error('down'));
        newDialog();
        await waitFor(() => expect(status()).toBe('probe failed: down'));
        expect(field<HTMLInputElement>('maxFps').value).toBe('30');
        expect(field<HTMLInputElement>('bitrate').value).toBe('1048576');
        expect(field<HTMLInputElement>('fit_to_screen').checked).toBe(true);
        expect(field<HTMLInputElement>('audioEnabled').checked).toBe(false);
        expect(field<HTMLSelectElement>('audioSource').value).toBe('mic');
    });
});

describe('the save button waits for the probe', () => {
    it('is disabled and stores nothing until the probe answers, then saves whole rows', async () => {
        const answer = holdProbe();
        newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        expect(settingsButton('save').disabled).toBe(true);
        turnAudioOff();
        settingsButton('save').click();
        expect(rows[SERIAL]).toBeUndefined();
        expect(settingsButton('save').textContent).toBe('save');

        answer(PROBE);
        await waitFor(() => expect(status()).toBe('ready'));
        expect(settingsButton('save').disabled).toBe(false);
        settingsButton('save').click();
        expect(rows[SERIAL]?.audio).toEqual({ enabled: false, source: 'output', codec: 'opus' });
        expect(rows[SERIAL]?.video).toMatchObject({ codec: 'h265' });
    });

    it('stays disabled after a failed probe, so a good row is not overwritten', async () => {
        const saved: Row = {
            video: videoRow('h264', AVC),
            audio: { enabled: false, source: 'output', codec: 'aac' },
        };
        rows[SERIAL] = structuredClone(saved);
        probeMock.mockRejectedValue(new Error('down'));
        newDialog();
        await waitFor(() => expect(status()).toBe('probe failed: down'));
        expect(settingsButton('save').disabled).toBe(true);
        settingsButton('save').click();
        expect(rows[SERIAL]).toEqual(saved);
    });
});

describe('saved audio settings', () => {
    it('come back on the same page and after a reload', async () => {
        const first = await openDialog();
        choose('audioCodec', 'aac');
        turnAudioOff();
        settingsButton('save').click();
        await closeDialog(first);

        const second = await openDialog();
        expect(field<HTMLInputElement>('audioEnabled').checked).toBe(false);
        expect(field<HTMLSelectElement>('audioCodec').value).toBe('aac');
        await closeDialog(second);

        reloadPage();
        await openDialog();
        expect(field<HTMLInputElement>('audioEnabled').checked).toBe(false);
        expect(field<HTMLSelectElement>('audioCodec').value).toBe('aac');
    });

    it('come back from a row 0.5.13 stored with an empty codec, in the dialog and on connect', async () => {
        rows[SERIAL] = { audio: { enabled: false, source: 'mic', codec: '' } };
        const dialog = await openDialog();
        expect(field<HTMLInputElement>('audioEnabled').checked).toBe(false);
        expect(field<HTMLSelectElement>('audioSource').value).toBe('mic');
        await closeDialog(dialog);

        expect(await connectFromCard()).toMatchObject({ audioEnabled: false, audioSource: 'mic', audioCodec: 'opus' });
    });

    it('offer and restore a codec whose encoder name ends with it', async () => {
        probeMock.mockResolvedValue({
            ...PROBE,
            audioEncoders: ['OMX.vendor.audio.encoder.aac', 'OMX.vendor.audio.encoder.FLAC', 'OMX.SEC.nopus.enc'],
        });
        rows[SERIAL] = { audio: { enabled: true, source: 'output', codec: 'flac' } };
        await openDialog();
        const select = field<HTMLSelectElement>('audioCodec');
        expect(Array.from(select.options, (o) => o.value)).toEqual(['aac', 'flac', 'raw']);
        expect(select.value).toBe('flac');
    });
});

describe('the card connect button (DeviceTracker.openConnectModal)', () => {
    it('streams with the codec, encoder and audio the dialog saved, after one probe', async () => {
        const dialog = await openDialog();
        choose('videoCodec', 'h264');
        choose('audioCodec', 'aac');
        settingsButton('save').click();
        await closeDialog(dialog);
        probeMock.mockClear();

        expect(await connectFromCard()).toEqual({
            videoCodec: 'h264',
            encoderName: AVC,
            audioEnabled: true,
            audioSource: 'output',
            audioCodec: 'aac',
        });
        expect(probeMock).toHaveBeenCalledOnce();
    });

    it('takes the codec of a row 0.5.13 wrote from its encoder', async () => {
        rows[SERIAL] = { video: videoRow(undefined, VP8) };
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'vp8', encoderName: VP8 });
    });

    it('replaces a saved encoder the device no longer has with the best one for that codec', async () => {
        probeMock.mockResolvedValue({ ...PROBE, videoEncoders: [AVC, HEVC, HW_HEVC] });
        rows[SERIAL] = { video: videoRow('h265', 'OMX.Gone.HEVC.Encoder') };
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'h265', encoderName: HW_HEVC });
    });

    // The server streams without sound when it is asked for playback below Android 13.
    it.each([
        ['11', '30', 'output'],
        ['12', '31', 'output'],
        ['12L', '32', 'output'],
        ['13', '33', 'playback'],
    ])('asks a device on Android %s with playback saved for a source it has', async (_android, sdk, audioSource) => {
        const audio = { enabled: true, source: 'playback', codec: 'aac' };
        rows[SERIAL] = { audio };
        expect(await connectFromCard(withSdk(sdk))).toMatchObject({
            audioEnabled: true,
            audioSource,
            audioCodec: 'aac',
        });
        expect(rows[SERIAL]).toEqual({ audio });
    });

    it('drops a saved codec the device has no encoder for, and picks one from the same probe', async () => {
        rows[SERIAL] = { video: videoRow('av1', 'c2.gone.av1.encoder') };
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'h265', encoderName: HEVC });
        expect(probeMock).toHaveBeenCalledOnce();
    });

    it('keeps a saved blank encoder blank', async () => {
        rows[SERIAL] = { video: videoRow('vp8', undefined) };
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'vp8', encoderName: null });
    });

    it('sends the saved codec with no encoder name when the probe fails', async () => {
        probeMock.mockRejectedValue(new Error('down'));
        rows[SERIAL] = { video: videoRow('vp8', VP8) };
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'vp8', encoderName: null });
        expect(probeMock).toHaveBeenCalledOnce();
    });

    it('picks by itself, from the same probe, for a saved codec this browser cannot decode', async () => {
        undecodable.add('vp8');
        rows[SERIAL] = { video: videoRow('vp8', VP8) };
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'h265', encoderName: HEVC });
        expect(probeMock).toHaveBeenCalledOnce();
    });

    // A browser without H.264: the saved row may come from another one, since the server keeps it.
    it.each([
        ['vp8', 'an answered', VP8, { videoCodec: 'av1', encoderName: AV1 }],
        ['h264', 'an answered', AVC, { videoCodec: 'av1', encoderName: AV1 }],
        ['vp8', 'a failed', VP8, { videoCodec: 'av1', encoderName: null }],
        ['h264', 'a failed', AVC, { videoCodec: 'av1', encoderName: null }],
    ])('never streams h264 the browser cannot decode: saved %s, %s probe', async (codec, answer, name, expected) => {
        for (const no of ['vp8', 'h264', 'h265']) undecodable.add(no);
        if (answer === 'a failed') probeMock.mockRejectedValue(new Error('down'));
        else probeMock.mockResolvedValue({ ...PROBE, videoEncoders: [AVC, HEVC, VP8, AV1] });
        rows[SERIAL] = { video: videoRow(codec, name) };
        expect(await connectFromCard()).toMatchObject(expected);
        expect(probeMock).toHaveBeenCalledOnce();
        expect(rows[SERIAL]).toEqual({ video: videoRow(codec, name) });
    });

    it('picks by itself, after one probe, when nothing is saved', async () => {
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'h265', encoderName: HEVC });
        expect(probeMock).toHaveBeenCalledOnce();
    });

    it.each([
        ['a saved codec', { video: videoRow('vp8', VP8) }],
        ['nothing saved', {}],
    ])('opens the stream window before the probe answers, with %s', async (_what, row) => {
        rows[SERIAL] = row;
        const answer = holdProbe();
        await pressConnect();
        expect(document.querySelector('dialog.connect-modal')).not.toBeNull();
        await waitFor(() => expect(probeMock).toHaveBeenCalledOnce());
        expect(sockets).toHaveLength(0);

        answer(PROBE);
        await waitFor(() => expect(sockets).toHaveLength(1));
    });

    it.each([
        ['a saved codec', { video: videoRow('vp8', VP8) }],
        ['nothing saved', {}],
    ])('starts no stream when the window is closed while the probe is out, with %s', async (_what, row) => {
        rows[SERIAL] = row;
        const started = vi.spyOn(StreamClientScrcpy.prototype, 'startStream');
        const answer = holdProbe();
        await pressConnect();
        await waitFor(() => expect(probeMock).toHaveBeenCalledOnce());

        Array.from(document.querySelectorAll<HTMLElement>('dialog.connect-modal .modal-close')).at(-1)!.click();
        answer(PROBE);
        // Everything startStream was going to do after the probe has now run.
        await started.mock.results[0]!.value;
        expect(sockets).toHaveLength(0);
        // No close event is coming that could release a touch handler: there must be none.
        expect(touchCreate).not.toHaveBeenCalled();
    });

    it('opens one stream, with the saved codec, when refresh is pressed while the probe is out', async () => {
        rows[SERIAL] = { video: videoRow('vp8', VP8) };
        const started = vi.spyOn(StreamClientScrcpy.prototype, 'startStream');
        const answer = holdProbe();
        await pressConnect();
        await waitFor(() => expect(probeMock).toHaveBeenCalledOnce());

        stream.client!.refreshStream();
        expect(sockets).toHaveLength(0);
        answer(PROBE);
        await started.mock.results[0]!.value;
        expect(sockets.map(asked)).toMatchObject([{ videoCodec: 'vp8', encoderName: VP8 }]);
    });

    it('starts nothing when refresh reaches a stream that was stopped', async () => {
        await connectFromCard();
        Array.from(document.querySelectorAll<HTMLElement>('dialog.connect-modal .modal-close')).at(-1)!.click();
        stream.client!.refreshStream();
        expect(sockets).toHaveLength(1);
        expect(touchRelease).toHaveBeenCalledOnce();
    });
});

describe('a browser that cannot play any format the device offers', () => {
    const SENTENCE = 'This browser cannot play any video format this device offers.';
    const ALL = ['h264', 'h265', 'av1', 'vp8', 'vp9'];
    const refuse = (...codecs: string[]) => {
        for (const codec of codecs) undecodable.add(codec);
    };
    const offer = (...videoEncoders: string[]) => probeMock.mockResolvedValue({ ...PROBE, videoEncoders });
    const connectButton = () => document.querySelector<HTMLButtonElement>('.modal-footer .connect-btn')!;

    /** Run `start` and wait until the startStream it leads to has ended, one way or the other. */
    async function ended(start: () => unknown): Promise<void> {
        const started = vi.spyOn(StreamClientScrcpy.prototype, 'startStream');
        await start();
        await Promise.allSettled([started.mock.results[0]!.value]);
    }

    /** startStream on a container of its own, as a library user or the embed page calls it. */
    async function startOne(options: StartStreamOptions = {}) {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const onError = vi.fn();
        const onDisconnect = vi.fn();
        await ended(() => startStream(container, UDID, { ...options, onError, onDisconnect }));
        return { container, onError, onDisconnect };
    }

    it.each([
        ['nothing saved', undefined],
        ['h264 saved in another browser', 'h264'],
    ])('the card says so in the stream window and opens no socket, with %s', async (_what, codec) => {
        refuse('h264');
        offer(AVC);
        const row = codec ? { video: videoRow(codec, AVC) } : {};
        rows[SERIAL] = row;
        await ended(pressConnect);
        expect(document.querySelector('.connect-modal-error')?.textContent).toBe(`stream failed: ${SENTENCE}`);
        expect(sockets).toHaveLength(0);
        expect(document.querySelector('.device-view')).toBeNull();
        expect(playerStop).toHaveBeenCalledOnce();
        expect(rows[SERIAL]).toEqual(row);
    });

    it('the dialog says so, offers what the device has, and keeps connect disabled', async () => {
        refuse('h264');
        offer(AVC);
        await openSettled();
        expect(status()).toBe(SENTENCE.toLowerCase());
        expect(document.querySelector('.modal-footer .status-text')?.classList.contains('status-error')).toBe(true);
        expect(Array.from(field<HTMLSelectElement>('videoCodec').options, (o) => o.value)).toEqual(['h264']);
        expect(connectButton().disabled).toBe(true);

        // Nothing in the dialog makes the browser play it.
        choose('videoCodec', 'h264');
        for (const button of ['reset', 'load', 'save'] as const) settingsButton(button).click();
        await waitFor(() => expect(rows[SERIAL]?.video).toBeDefined());
        connectButton().click();
        expect(connectButton().disabled).toBe(true);
        expect(status()).toBe(SENTENCE.toLowerCase());
        expect(probeMock).toHaveBeenCalledOnce();
        expect(sockets).toHaveLength(0);
    });

    it('the dialog can connect after a second probe that finds a format', async () => {
        refuse('h264');
        offer(AVC);
        const dialog = await openSettled();
        expect(connectButton().disabled).toBe(true);
        offer(AVC, VP9);
        await (dialog as unknown as { runProbe(): Promise<void> }).runProbe();
        expect([status(), connectButton().disabled, videoCodec()]).toEqual(['ready', false, 'vp9']);
    });

    it.each<[string, StartStreamOptions]>([
        ['no format named', {}],
        ['h264 named', { codec: 'h264', encoder: AVC }],
        ['another refused format named', { codec: 'h265' }],
    ])('startStream tells onError once and frees the container, with %s', async (_what, options) => {
        refuse('h264', 'h265');
        offer(AVC);
        const { container, onError, onDisconnect } = await startOne(options);
        expect(onError).toHaveBeenCalledExactlyOnceWith(new Error(SENTENCE));
        expect(onDisconnect).not.toHaveBeenCalled();
        expect(sockets).toHaveLength(0);
        expect(container.childElementCount).toBe(0);
        expect(container.hasAttribute(ACTIVE)).toBe(false);
        expect(probeMock).toHaveBeenCalledOnce();
    });

    it('says so after a failed device probe only when the browser refuses every format', async () => {
        probeMock.mockRejectedValue(new Error('down'));
        refuse(...ALL);
        const { onError } = await startOne();
        expect(onError).toHaveBeenCalledExactlyOnceWith(new Error(SENTENCE));
        expect(sockets).toHaveLength(0);
    });

    it('says so for a device that names no format we know when the browser refuses h264', async () => {
        refuse('h264');
        offer('OMX.vendor.mystery');
        const { onError } = await startOne();
        expect(onError).toHaveBeenCalledExactlyOnceWith(new Error(SENTENCE));
        expect(sockets).toHaveLength(0);
    });

    it('stays silent when the window was closed while the probe was out', async () => {
        refuse('h264');
        const answer = holdProbe();
        const said = vi.spyOn(console, 'error');
        await ended(async () => {
            await pressConnect();
            await waitFor(() => expect(probeMock).toHaveBeenCalledOnce());
            Array.from(document.querySelectorAll<HTMLElement>('dialog.connect-modal .modal-close')).at(-1)!.click();
            answer({ ...PROBE, videoEncoders: [AVC] });
        });
        expect(document.querySelector('.connect-modal-error')).toBeNull();
        expect(said).not.toHaveBeenCalled();
        expect(sockets).toHaveLength(0);
    });

    it.each(['h264', 'h265'] as const)(
        'a refused %s that was named gives way to what the device has',
        async (codec) => {
            refuse('h264', 'h265');
            offer(AVC, HEVC, VP9);
            const { onError } = await startOne({ codec, encoder: AVC });
            expect(sockets.map(asked)).toMatchObject([{ videoCodec: 'vp9', encoderName: VP9 }]);
            expect(onError).not.toHaveBeenCalled();
        },
    );

    describe('is not what these are', () => {
        it('a browser with h264 beside a device that offers only that', async () => {
            refuse('h265', 'av1', 'vp8', 'vp9');
            offer(AVC);
            expect(await connectFromCard()).toMatchObject({ videoCodec: 'h264', encoderName: AVC });
        });

        it('a browser with h264 when the format named is refused: h264, without a device probe', async () => {
            refuse('vp9');
            await startOne({ codec: 'vp9', encoder: VP9 });
            expect(sockets.map(asked)).toMatchObject([{ videoCodec: 'h264', encoderName: null }]);
            expect(probeMock).not.toHaveBeenCalled();
        });

        it.each<[string, StartStreamOptions]>([
            ['no format named', {}],
            ['h264 named', { codec: 'h264' }],
            ['vp9 named', { codec: 'vp9' }],
        ])('a browser that cannot tell: h264 as ever, with %s', async (_what, options) => {
            for (const codec of ALL) unanswered.add(codec);
            await startOne(options);
            expect(sockets.map(asked)).toMatchObject([{ videoCodec: 'h264', encoderName: null }]);
        });

        it('a browser that cannot tell, in the dialog', async () => {
            for (const codec of ALL) unanswered.add(codec);
            offer(AVC);
            await openDialog();
            expect(connectButton().disabled).toBe(false);
        });

        it('a failed device probe in a browser that plays something', async () => {
            probeMock.mockRejectedValue(new Error('down'));
            refuse('h265', 'h264', 'av1', 'vp8');
            await startOne();
            expect(sockets.map(asked)).toMatchObject([{ videoCodec: 'vp9', encoderName: null }]);
        });
    });
});

describe('the card connect button while the device’s properties are not known yet', () => {
    it('asks for audio when nothing is saved, for the server to decide', async () => {
        expect(await connectFromCard(young)).toMatchObject({ audioEnabled: true, audioSource: 'output' });
    });

    it('asks for the saved audio', async () => {
        rows[SERIAL] = { audio: { enabled: true, source: 'playback', codec: 'aac' } };
        expect(await connectFromCard(young)).toMatchObject({
            audioEnabled: true,
            audioSource: 'playback',
            audioCodec: 'aac',
        });
    });

    it('still asks for no audio on a version known to be too old', async () => {
        expect(await connectFromCard(withSdk('29'))).toMatchObject({ audioEnabled: false });
    });

    it('goes by the properties that arrived while the settings were read', async () => {
        const release = holdSettings();
        let current = young;
        const pressed = pressConnect(young, () => current);
        await waitFor(() => expect(fetch).toHaveBeenCalled());
        current = { ...withSdk('29'), deviceKind: 'phone' } as GoogDeviceDescriptor;
        release();
        await pressed;
        await waitFor(() => expect(sockets).toHaveLength(1));
        expect(asked(sockets[0]!)).toMatchObject({ audioEnabled: false });
        expect(stream.kind).toBe('phone');
    });
});

describe('a save made while the address has no serial', () => {
    it('is what the page shows and streams with once the serial is back', async () => {
        rows[SERIAL] = {
            video: videoRow('h264', AVC),
            audio: { enabled: true, source: 'output', codec: 'opus' },
        };
        const dialog = await openDialog();
        settingsService.bindSerial(UDID, '');
        choose('videoCodec', 'vp8');
        turnAudioOff();
        settingsButton('save').click();
        await waitFor(() => expect(rows[SERIAL]?.video).toMatchObject({ codec: 'vp8' }));
        settingsService.bindSerial(UDID, SERIAL);
        await closeDialog(dialog);

        const again = await openDialog();
        expect([videoCodec(), field<HTMLInputElement>('audioEnabled').checked]).toEqual(['vp8', false]);
        await closeDialog(again);
        expect(await connectFromCard()).toMatchObject({ videoCodec: 'vp8', audioEnabled: false });
    });
});

describe('a stream that breaks before it has a socket', () => {
    /** Click and keydown listeners on the document that are still there. */
    function trackDocumentListeners(): Set<unknown> {
        const left = new Set<unknown>();
        const { addEventListener: add, removeEventListener: remove } = document;
        vi.spyOn(document, 'addEventListener').mockImplementation((type: string, fn: unknown, options?: unknown) => {
            if (type === 'click' || type === 'keydown') left.add(fn);
            add.call(document, type, fn as EventListener, options as AddEventListenerOptions);
        });
        vi.spyOn(document, 'removeEventListener').mockImplementation((type: string, fn: unknown) => {
            left.delete(fn);
            remove.call(document, type, fn as EventListener);
        });
        return left;
    }

    it.each(['on', 'getVideoSettings', 'toolbox', 'setParent', 'setVideoSettings', 'socket'])(
        'takes down what is there and reports once, when it breaks at %s',
        async (step) => {
            const listeners = trackDocumentListeners();
            stream.breakAt = step;
            const container = document.createElement('div');
            document.body.appendChild(container);
            const onError = vi.fn();
            const onDisconnect = vi.fn();
            startStream(container, UDID, { codec: 'h264', onError, onDisconnect });
            await waitFor(() => expect(onError).toHaveBeenCalled());

            expect(onError).toHaveBeenCalledExactlyOnceWith(new Error(`${step} broke`));
            expect(onDisconnect).not.toHaveBeenCalled();
            expect(container.childElementCount).toBe(0);
            expect(touchRelease).toHaveBeenCalledTimes(touchCreate.mock.calls.length);
            // Up to getVideoSettings there is only a player that was never started.
            expect(playerStop).toHaveBeenCalledTimes(step === 'on' || step === 'getVideoSettings' ? 0 : 1);
            expect(listeners.size).toBe(0);
            expect(sockets).toHaveLength(0);
        },
    );

    it('can be started again on the same container from inside onError', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('server gone')));
        const container = document.createElement('div');
        document.body.appendChild(container);
        let second: ReturnType<typeof startStream> | undefined;
        const first = startStream(container, UDID, {
            codec: 'vp8',
            onError: () => {
                expect(container.hasAttribute(ACTIVE)).toBe(false);
                vi.stubGlobal('fetch', vi.fn(fakeServer));
                second = startStream(container, UDID, { codec: 'vp8' });
            },
        });
        await waitFor(() => expect(sockets).toHaveLength(1));

        // The old handle has nothing left to stop, unmark or empty.
        first.stop();
        expect(container.hasAttribute(ACTIVE)).toBe(true);
        expect(container.querySelectorAll('.device-view')).toHaveLength(1);
        expect(playerStop).not.toHaveBeenCalled();
        second!.stop();
        expect(container.hasAttribute(ACTIVE)).toBe(false);
        expect(container.childElementCount).toBe(0);
    });
});

describe('the dialog probes until one probe has finished', () => {
    const saved = (): Row => ({
        video: videoRow('vp8', VP8),
        audio: { enabled: false, source: 'mic', codec: 'aac' },
    });
    const usable = () => expect(settingsButton('save').disabled).toBe(false);

    it('load probes again after the settings of a new serial could not be read', async () => {
        rows[SERIAL] = saved();
        settingsService.bindSerial(UDID, '');
        const answer = holdProbe();
        newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        settingsService.bindSerial(UDID, SERIAL);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('server gone')));
        answer(PROBE);
        await waitFor(() => expect(status()).toBe('probe failed: server gone'));

        vi.stubGlobal('fetch', vi.fn(fakeServer));
        settingsButton('load').click();
        await waitFor(() => expect(status()).toBe('ready'));
        usable();
        expect([videoCodec(), encoder(), ...audioChoice()]).toEqual(['vp8', VP8, false, 'mic', 'aac']);
    });

    it('load probes again after the device did not answer', async () => {
        probeMock.mockRejectedValueOnce(new Error('down'));
        newDialog();
        await waitFor(() => expect(status()).toBe('probe failed: down'));
        settingsButton('load').click();
        await waitFor(() => expect(status()).toBe('ready'));
        usable();
    });

    it('two clicks on load after unreadable settings start one probe', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('server gone')));
        newDialog();
        await waitFor(() => expect(status()).toContain('server gone'));
        vi.stubGlobal('fetch', vi.fn(fakeServer));
        settingsButton('load').click();
        settingsButton('load').click();
        await waitFor(() => expect(status()).toBe('ready'));
        expect(probeMock).toHaveBeenCalledOnce();
    });

    it('load starts no second probe while one is out, nor once one has finished', async () => {
        const answer = holdProbe();
        newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        settingsButton('load').click();
        answer(PROBE);
        await waitFor(() => expect(status()).toBe('ready'));
        settingsButton('load').click();
        expect(probeMock).toHaveBeenCalledOnce();
    });
});

describe('a dialog opened while the last one for the device is still fading out', () => {
    const row = (): Row => ({
        video: {
            codec: 'vp8',
            settings: {
                bitrate: 1048576,
                maxFps: 30,
                iFrameInterval: 7,
                bounds: { width: 800, height: 600 },
                displayId: 0,
                codecOptions: 'profile:int=1',
                encoderName: VP8,
            },
            fit: false,
        },
    });

    /** Close a dialog, open the next at once, and return it ready, with the old one still on the page. */
    async function reopen(): Promise<HTMLDialogElement> {
        const first = await openDialog();
        const old = document.querySelector('dialog')!;
        // The fade ends when the test does, however slow the box is.
        old.remove = () => {};
        (first as unknown as { close(): void }).close();
        newDialog();
        const [stillThere, dialog] = document.querySelectorAll('dialog');
        expect(stillThere).toBe(old);
        await waitFor(() => expect(dialog!.querySelector('.status-text')?.textContent).toBe('ready'));
        return dialog!;
    }

    beforeEach(() => {
        rows[SERIAL] = row();
    });

    it('shows the saved values, and save stores them again', async () => {
        const dialog = await reopen();
        const value = (name: string) => dialog.querySelector<HTMLInputElement>(`[id^="${name}_"]`)?.value;
        expect([value('maxFps'), value('bitrate'), value('maxWidth')]).toEqual(['30', '1048576', '800']);
        dialog.querySelectorAll<HTMLButtonElement>('.modal-settings button')[2]!.click();
        expect(rows[SERIAL]?.video).toMatchObject(row().video!);
    });

    it('connects with the values it shows', async () => {
        const dialog = await reopen();
        const fps = dialog.querySelector<HTMLInputElement>('[id^="maxFps_"]')!;
        fps.value = '24';
        dialog.querySelector<HTMLButtonElement>('.connect-btn')!.click();
        await waitFor(() => expect(sockets).toHaveLength(1));
        const query = new URL(sockets[0]!).searchParams;
        expect([query.get('maxFps'), query.get('bitrate')]).toEqual(['24', '1048576']);
    });

    it('has labels that point at its own fields', async () => {
        const dialog = await reopen();
        const labels = Array.from(dialog.querySelectorAll('label'));
        expect(labels.length).toBeGreaterThan(10);
        for (const label of labels) expect(dialog.contains(label.control), label.textContent ?? '').toBe(true);
    });
});

describe('a page whose video player is not loaded', () => {
    it('shows and saves the settings, and connect says why it cannot stream', async () => {
        vi.stubGlobal('isSecureContext', true);
        vi.mocked(StreamClientScrcpy.getPlayers).mockReturnValue([]);
        rows[SERIAL] = { video: videoRow('vp8', VP8) };
        await openDialog();
        expect([videoCodec(), encoder(), field<HTMLInputElement>('maxFps').value]).toEqual(['vp8', VP8, '30']);
        choose('videoCodec', 'h264');
        settingsButton('save').click();
        expect(rows[SERIAL]?.video).toMatchObject({ codec: 'h264', settings: { maxFps: 30 } });

        document.querySelector<HTMLButtonElement>('.modal-footer .connect-btn')!.click();
        expect(status()).toBe('connect failed: the video player is not loaded');
    });
});

describe('closing the dialog stops what is still to come', () => {
    type Steps = { init(): Promise<void>; runProbe(): Promise<void> };
    const spyOnStep = (step: keyof Steps) => vi.spyOn(ConfigureScrcpy.prototype as unknown as Steps, step);
    const formFields = () => document.querySelectorAll('dialog input, dialog select').length;
    const shut = (dialog: ConfigureScrcpy) => (dialog as unknown as { close(): void }).close();

    it.each([
        ['are read', fakeServer],
        ['cannot be read', () => Promise.reject(new Error('server gone'))],
    ])('while the saved settings load, when they then %s', async (_what, answer) => {
        const init = spyOnStep('init');
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, options?: RequestInit) => {
                await gate;
                return answer(url, options);
            }),
        );
        const dialog = newDialog();
        shut(dialog);
        release();
        await init.mock.results[0]!.value;
        expect(formFields()).toBe(0);
        expect(probeMock).not.toHaveBeenCalled();
    });

    it('while the device is probed', async () => {
        settingsService.bindSerial(UDID, '');
        const probed = spyOnStep('runProbe');
        const answer = holdProbe();
        const dialog = newDialog();
        await waitFor(() => expect(status()).toBe('probing...'));
        settingsService.bindSerial(UDID, SERIAL);
        vi.mocked(fetch).mockClear();
        shut(dialog);
        answer(PROBE);
        await probed.mock.results[0]!.value;
        // Neither the new serial's settings nor the form are wanted any more.
        expect(fetch).not.toHaveBeenCalled();
        expect(status()).toBe('probing...');
        expect(settingsButton('save').disabled).toBe(true);
    });

    it('while load reads the settings again', async () => {
        probeMock.mockRejectedValue(new Error('down'));
        const dialog = newDialog();
        await waitFor(() => expect(status()).toBe('probe failed: down'));
        probeMock.mockClear();
        settingsService.bindSerial(UDID, 'ZY22OTHER01');
        const release = holdSettings();
        settingsButton('load').click();
        shut(dialog);
        release();
        await settingsService.hydrateDevice(UDID);
        await new Promise((r) => setTimeout(r, 0));
        expect(probeMock).not.toHaveBeenCalled();
    });
});

describe('stopping a stream before it has connected', () => {
    function start(onError = vi.fn()) {
        const started = vi.spyOn(StreamClientScrcpy.prototype, 'startStream');
        const container = document.createElement('div');
        document.body.appendChild(container);
        const handle = startStream(container, UDID, { onError });
        return { container, handle, onError, done: () => started.mock.results[0]!.value as Promise<void> };
    }

    it('starts nothing when the saved settings have not loaded yet', async () => {
        const { container, handle, onError, done } = start();
        handle.stop();
        await done();
        expect(container.querySelector('.device-view')).toBeNull();
        expect(probeMock).not.toHaveBeenCalled();
        expect(sockets).toHaveLength(0);
        expect(onError).not.toHaveBeenCalled();
    });

    it('reports no error when choosing a codec fails after the stop', async () => {
        const answer = holdProbe();
        const { handle, onError, done } = start();
        await waitFor(() => expect(probeMock).toHaveBeenCalledOnce());
        handle.stop();
        stream.decodeError = new Error('decoder gone');
        answer(PROBE);
        await done();
        expect(onError).not.toHaveBeenCalled();
        expect(sockets).toHaveLength(0);
    });

    it('still reports that error to a stream that was not stopped', async () => {
        const { container, onError, done } = start();
        stream.decodeError = new Error('decoder gone');
        await expect(done()).rejects.toThrow('decoder gone');
        await waitFor(() => expect(onError).toHaveBeenCalled());
        expect(onError).toHaveBeenCalledExactlyOnceWith(stream.decodeError);
        // The view was up by then: it goes. Touch waits for the socket.
        expect(container.querySelector('.device-view')).toBeNull();
        expect(touchCreate).not.toHaveBeenCalled();
    });
});

describe('a caller that names the codec', () => {
    it('config stream connect sends the dialog choice and does not probe again', async () => {
        rows[SERIAL] = { video: videoRow('h264', AVC) };
        await openDialog();
        choose('videoCodec', 'vp8');
        document.querySelector<HTMLButtonElement>('.modal-footer .connect-btn')!.click();
        await waitFor(() => expect(sockets).toHaveLength(1));
        expect(asked(sockets[0]!)).toMatchObject({ videoCodec: 'vp8', encoderName: VP8 });
        // The dialog's own probe is the only one.
        expect(probeMock).toHaveBeenCalledOnce();
    });

    it('startStream never probes, and does not look at what was saved', async () => {
        rows[SERIAL] = { video: videoRow('h264', AVC) };
        const container = document.createElement('div');
        document.body.appendChild(container);
        startStream(container, UDID, { codec: 'vp8', encoder: 'OMX.my.vp8.encoder' });
        await waitFor(() => expect(sockets).toHaveLength(1));
        expect(asked(sockets[0]!)).toMatchObject({ videoCodec: 'vp8', encoderName: 'OMX.my.vp8.encoder' });
        expect(probeMock).not.toHaveBeenCalled();
    });

    it('startStream without a codec still picks by itself, whatever was saved', async () => {
        rows[SERIAL] = { video: videoRow('vp8', VP8) };
        const container = document.createElement('div');
        document.body.appendChild(container);
        startStream(container, UDID);
        await waitFor(() => expect(sockets).toHaveLength(1));
        expect(asked(sockets[0]!)).toMatchObject({ videoCodec: 'h265', encoderName: HEVC });
        expect(probeMock).toHaveBeenCalledOnce();
    });
});
