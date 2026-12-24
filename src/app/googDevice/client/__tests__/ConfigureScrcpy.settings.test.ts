// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../../../common/Action';
import { waitFor } from '../../../../testSupport/waitFor';
import type GoogDeviceDescriptor from '../../../../types/GoogDeviceDescriptor';
import type { ParamsStreamScrcpy } from '../../../../types/ParamsStreamScrcpy';
import type { PlayerClass } from '../../../player/BasePlayer';
import Size from '../../../Size';
import VideoSettings from '../../../VideoSettings';

const { settingsVideo, probeMock, getPlayersMock, setDeviceVideoMock, webCodecsLoadMock, webCodecsFitMock } =
    vi.hoisted(() => {
        const video: { value: Record<string, unknown> | undefined } = { value: undefined };
        return {
            settingsVideo: video,
            probeMock: vi.fn(),
            getPlayersMock: vi.fn(),
            setDeviceVideoMock: vi.fn((_udid: string, patch: Record<string, unknown>) => {
                video.value = { ...(video.value ?? {}), ...patch };
            }),
            webCodecsLoadMock: vi.fn(),
            webCodecsFitMock: vi.fn(),
        };
    });

vi.mock('../../../client/SettingsService', () => ({
    settingsService: {
        hydrateDevice: vi.fn().mockResolvedValue(undefined),
        bindingOf: () => 0,
        getDeviceVideo: vi.fn(() => settingsVideo.value),
        getDeviceAudio: vi.fn(() => undefined),
        setDeviceVideo: setDeviceVideoMock,
        setDeviceAudio: vi.fn(),
    },
}));

vi.mock('../../../client/DeviceProbeClient', () => ({
    DeviceProbeClient: { probe: probeMock },
}));

vi.mock('../StreamClientScrcpy', () => ({
    StreamClientScrcpy: { getPlayers: getPlayersMock, createPlayer: vi.fn() },
}));

vi.mock('../../../player/WebCodecsPlayer', () => ({
    WebCodecsPlayer: {
        playerFullName: 'connect',
        loadVideoSettings: webCodecsLoadMock,
        getFitToScreenStatus: webCodecsFitMock,
    },
}));

import { ConfigureScrcpy } from '../ConfigureScrcpy';

const UDID = 'R58N336CRYD';
const ESCAPED = `udid_${UDID}`;
const PROBE = {
    width: 1080,
    height: 2400,
    density: 420,
    sdkInt: 33,
    videoEncoders: [
        'c2.android.avc.encoder',
        'c2.android.hevc.encoder',
        'OMX.Exynos.AVC.Encoder',
        'OMX.Exynos.HEVC.Encoder',
        'c2.android.vp8.encoder',
        'c2.android.vp9.encoder',
    ],
    audioEncoders: ['c2.android.opus.encoder'],
};

function openModal(): ConfigureScrcpy {
    const descriptor = {
        udid: UDID,
        deviceKind: 'phone',
        'ro.build.version.sdk': '33',
    } as unknown as GoogDeviceDescriptor;
    const params = { action: ACTION.STREAM_SCRCPY } as ParamsStreamScrcpy;
    return new ConfigureScrcpy({} as never, descriptor, 'SM-A515F', params);
}

function byId<T extends HTMLElement>(id: string): T {
    const element = document.getElementById(id);
    if (!element) throw new Error(`missing #${id}`);
    return element as T;
}

beforeEach(() => {
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    settingsVideo.value = undefined;
    probeMock.mockReset();
    probeMock.mockResolvedValue(PROBE);
    getPlayersMock.mockReset();
    setDeviceVideoMock.mockClear();
    webCodecsLoadMock.mockReset();
    webCodecsFitMock.mockReset();
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('ConfigureScrcpy settings persistence', () => {
    it('restores the saved codec and encoder instead of resetting them to the probe default', async () => {
        settingsVideo.value = {
            codec: 'vp8',
            fit: true,
            settings: {
                bitrate: 2_000_000,
                maxFps: 24,
                iFrameInterval: 1,
                encoderName: 'c2.android.vp8.encoder',
                bounds: null,
                displayId: 0,
            },
        };
        const stored = new VideoSettings({
            bitrate: 2_000_000,
            maxFps: 24,
            iFrameInterval: 1,
            encoderName: 'c2.android.vp8.encoder',
        });
        const playerClass = {
            playerFullName: 'connect',
            loadVideoSettings: () => stored,
            getFitToScreenStatus: () => true,
        } as unknown as PlayerClass;
        getPlayersMock.mockReturnValue([playerClass]);

        openModal();

        await waitFor(() => expect(byId<HTMLSelectElement>(`videoCodec_${ESCAPED}`).options.length).toBeGreaterThan(0));
        await waitFor(() =>
            expect(byId<HTMLSelectElement>(`encoderName_${ESCAPED}`).options.length).toBeGreaterThan(1),
        );

        expect(byId<HTMLSelectElement>(`videoCodec_${ESCAPED}`).value).toBe('vp8');
        expect(byId<HTMLSelectElement>(`encoderName_${ESCAPED}`).value).toBe('c2.android.vp8.encoder');
        expect(byId<HTMLInputElement>(`maxFps_${ESCAPED}`).value).toBe('24');
        expect(byId<HTMLInputElement>(`fit_to_screen_${ESCAPED}`).checked).toBe(true);

        // The save button must persist the whole current selection, codec included.
        const save = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-settings button')).find(
            (b) => b.textContent === 'save',
        );
        save?.click();

        expect(setDeviceVideoMock).toHaveBeenCalledOnce();
        const patch = setDeviceVideoMock.mock.calls[0]![1] as Record<string, unknown>;
        expect(patch).toMatchObject({ codec: 'vp8', fit: true });
        expect(patch['settings']).toMatchObject({
            bitrate: 2_000_000,
            maxFps: 24,
            encoderName: 'c2.android.vp8.encoder',
        });
    });

    it('loads and saves video settings even when no player class is registered', async () => {
        settingsVideo.value = { codec: 'h264' };
        const fallback = new VideoSettings({
            bitrate: 1_234_567,
            maxFps: 42,
            iFrameInterval: 7,
            bounds: new Size(640, 480),
        });
        webCodecsLoadMock.mockReturnValue(fallback);
        webCodecsFitMock.mockReturnValue(true);
        getPlayersMock.mockReturnValue([]);

        openModal();

        await waitFor(() => expect(byId<HTMLSelectElement>(`videoCodec_${ESCAPED}`).options.length).toBeGreaterThan(0));
        await waitFor(() => expect(webCodecsLoadMock).toHaveBeenCalled());

        expect(webCodecsLoadMock).toHaveBeenCalled();
        expect(byId<HTMLInputElement>(`maxFps_${ESCAPED}`).value).toBe('42');
        expect(byId<HTMLInputElement>(`fit_to_screen_${ESCAPED}`).checked).toBe(true);
        expect(byId<HTMLSelectElement>(`videoCodec_${ESCAPED}`).value).toBe('h264');

        const save = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-settings button')).find(
            (b) => b.textContent === 'save',
        );
        save?.click();

        expect(setDeviceVideoMock).toHaveBeenCalledOnce();
        const patch = setDeviceVideoMock.mock.calls[0]![1] as Record<string, unknown>;
        expect(patch).toMatchObject({ codec: 'h264', fit: true });
        expect(patch['settings']).toMatchObject({ bitrate: 1_234_567, maxFps: 42 });
    });
});
