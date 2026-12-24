// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../../../common/Action';
import type { ProbeResult } from '../../../../common/ProbeResult';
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
 * The settings service, the audio store, the dialog and
 * `DeviceTracker.openConnectModal` are all real here. Only the edges are
 * replaced: the settings API (an in-memory row per serial, merged per scope as
 * the server does), the device probe, and the modal that would start a stream.
 */

const { probeMock, connectModals } = vi.hoisted(() => ({
    probeMock: vi.fn(),
    connectModals: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../client/DeviceProbeClient', () => ({ DeviceProbeClient: { probe: probeMock } }));

vi.mock('../ConnectModal', () => ({
    ConnectModal: class {
        constructor(params: Record<string, unknown>) {
            connectModals.push(params);
        }
    },
}));

import { ConfigureScrcpy } from '../ConfigureScrcpy';
import { DeviceTracker } from '../DeviceTracker';
import { StreamClientScrcpy } from '../StreamClientScrcpy';

const UDID = '192.168.1.50:5555';
const SERIAL = 'G4N0TEST';
const AVC = 'c2.android.avc.encoder';
const HEVC = 'c2.android.hevc.encoder';
const VP8 = 'c2.android.vp8.encoder';
const HW_HEVC = 'OMX.Exynos.HEVC.Encoder';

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

function fakeServer(input: string, init?: RequestInit): Promise<Response> {
    const url = new URL(input, 'http://localhost');
    if (url.pathname !== '/api/settings/device') return Promise.resolve(new Response('{}', { status: 200 }));
    const key = url.searchParams.get('udid') as string;
    if (init?.method === 'PATCH') rows[key] = { ...rows[key], ...(JSON.parse(init.body as string) as Row) };
    return Promise.resolve(new Response(JSON.stringify(rows[key] ?? {}), { status: 200 }));
}

/** Forget what this page has read, as a reload does; the server's rows stay. */
function reloadPage(): void {
    document.body.innerHTML = '';
    (settingsService as unknown as { deviceCache: Map<string, unknown> }).deviceCache.clear();
}

function newDialog(): ConfigureScrcpy {
    return new ConfigureScrcpy({} as never, descriptor, 'AFTKM', {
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

function turnAudioOff(): void {
    const box = field<HTMLInputElement>('audioEnabled');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
}

/** The settings row's buttons by position: save renames itself for a moment after a click. */
function settingsButton(name: 'reset' | 'load' | 'save'): HTMLButtonElement {
    const buttons = document.querySelectorAll<HTMLButtonElement>('.modal-settings button');
    return buttons[['reset', 'load', 'save'].indexOf(name)]!;
}

/** Press the card's connect button: the click handler's own method. */
function pressConnect(): Promise<void> {
    const link = document.createElement('a');
    link.setAttribute('href', `/#!action=stream&udid=${encodeURIComponent(UDID)}&player=webcodecs`);
    const tracker = DeviceTracker.prototype as unknown as {
        openConnectModal(device: GoogDeviceDescriptor, link: HTMLAnchorElement): Promise<void>;
    };
    return tracker.openConnectModal.call({ params: {} }, descriptor, link);
}

async function connectParams(): Promise<Record<string, unknown>> {
    await pressConnect();
    expect(connectModals).toHaveLength(1);
    return connectModals[0]!;
}

const videoRow = (codec: string | undefined, encoderName: string | undefined): Record<string, unknown> => ({
    ...(codec === undefined ? {} : { codec }),
    settings: { bitrate: 1048576, maxFps: 30, ...(encoderName === undefined ? {} : { encoderName }) },
    fit: false,
});

beforeEach(() => {
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    vi.stubGlobal('fetch', vi.fn(fakeServer));
    vi.spyOn(StreamClientScrcpy, 'getPlayers').mockReturnValue([WebCodecsPlayer]);
    vi.spyOn(StreamClientScrcpy, 'createPlayer').mockImplementation(
        (_name, udid) =>
            ({
                getVideoSettings: () => WebCodecsPlayer.loadVideoSettings(udid),
                setVideoSettings: () => {},
            }) as unknown as BasePlayer,
    );
    rows = {};
    connectModals.length = 0;
    probeMock.mockReset();
    probeMock.mockResolvedValue(PROBE);
    reloadPage();
    settingsService.bindSerial(UDID, SERIAL);
});

afterEach(() => {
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
    });
});

describe('the save button waits for the probe', () => {
    it('is disabled and stores nothing until the probe answers, then saves whole rows', async () => {
        let answer: (result: ProbeResult) => void = () => {};
        probeMock.mockReturnValue(
            new Promise<ProbeResult>((resolve) => {
                answer = resolve;
            }),
        );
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

        expect(await connectParams()).toMatchObject({ audioEnabled: false, audioSource: 'mic', audioCodec: 'opus' });
    });
});

describe('the card connect button (DeviceTracker.openConnectModal)', () => {
    it('streams with the codec, encoder and audio the dialog saved', async () => {
        const dialog = await openDialog();
        choose('videoCodec', 'h264');
        choose('audioCodec', 'aac');
        settingsButton('save').click();
        await closeDialog(dialog);

        expect(await connectParams()).toMatchObject({
            videoCodec: 'h264',
            encoderName: AVC,
            audioEnabled: true,
            audioCodec: 'aac',
        });
    });

    it('takes the codec of a row 0.5.13 wrote from its encoder', async () => {
        rows[SERIAL] = { video: videoRow(undefined, AVC) };
        expect(await connectParams()).toMatchObject({ videoCodec: 'h264', encoderName: AVC });
    });

    it('replaces a saved encoder the device no longer has with the best one for that codec', async () => {
        probeMock.mockResolvedValue({ ...PROBE, videoEncoders: [AVC, HEVC, HW_HEVC] });
        rows[SERIAL] = { video: videoRow('h265', 'OMX.Gone.HEVC.Encoder') };
        expect(await connectParams()).toMatchObject({ videoCodec: 'h265', encoderName: HW_HEVC });
    });

    it('drops a saved codec the device has no encoder for, so the stream picks one', async () => {
        rows[SERIAL] = { video: videoRow('av1', 'c2.gone.av1.encoder') };
        const params = await connectParams();
        expect(params['videoCodec']).toBeUndefined();
        expect(params['encoderName']).toBeUndefined();
    });

    it('keeps a saved blank encoder blank', async () => {
        rows[SERIAL] = { video: videoRow('h264', undefined) };
        const params = await connectParams();
        expect(params['videoCodec']).toBe('h264');
        expect(params['encoderName']).toBeUndefined();
    });

    it('sends the saved codec with no encoder name when the probe fails', async () => {
        probeMock.mockRejectedValue(new Error('down'));
        rows[SERIAL] = { video: videoRow('h264', AVC) };
        const params = await connectParams();
        expect(params['videoCodec']).toBe('h264');
        expect(params['encoderName']).toBeUndefined();
    });

    it('leaves the choice, and the one probe it needs, to the stream when nothing is saved', async () => {
        const params = await connectParams();
        expect(params['videoCodec']).toBeUndefined();
        expect(params['encoderName']).toBeUndefined();
        expect(probeMock).not.toHaveBeenCalled();
    });

    it('opens one stream for a second click while the probe is still out', async () => {
        let answer: (result: ProbeResult) => void = () => {};
        probeMock.mockReturnValue(
            new Promise<ProbeResult>((resolve) => {
                answer = resolve;
            }),
        );
        rows[SERIAL] = { video: videoRow('h264', AVC) };
        const first = pressConnect();
        await waitFor(() => expect(probeMock).toHaveBeenCalledOnce());
        const second = pressConnect();
        await second;
        answer(PROBE);
        await first;
        expect(connectModals).toHaveLength(1);

        // The button works again once that stream has opened.
        probeMock.mockResolvedValue(PROBE);
        await pressConnect();
        expect(connectModals).toHaveLength(2);
    });
});
