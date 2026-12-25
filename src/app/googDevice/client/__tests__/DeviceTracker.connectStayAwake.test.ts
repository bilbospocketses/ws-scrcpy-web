// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #1020: the card's connect button opens the stream without the config dialog,
 * so the choice saved there has to be read back by the button's own path. A
 * stream link opens through the same method.
 */

/** What each opened stream modal was given. */
const opened = vi.hoisted(() => [] as { udid: string; stayAwake?: boolean }[]);
vi.mock('../ConnectModal', () => ({
    ConnectModal: class {
        constructor(params: { udid: string; stayAwake?: boolean }) {
            opened.push(params);
        }
    },
}));

import type GoogDeviceDescriptor from '../../../../types/GoogDeviceDescriptor';
import { settingsService } from '../../../client/SettingsService';
import type { BasePlayer, PlayerClass } from '../../../player/BasePlayer';
import VideoSettings from '../../../VideoSettings';
import { DeviceTracker } from '../DeviceTracker';
import { StreamClientScrcpy } from '../StreamClientScrcpy';

const UDID = 'device-1';
const descriptor = { udid: UDID, 'ro.build.version.sdk': '34' } as GoogDeviceDescriptor;

type ConnectButton = { openConnectModal(device: GoogDeviceDescriptor, link: HTMLAnchorElement): Promise<void> };

/** Press connect on the card of a device whose saved choice is `stayAwake`. */
async function connect(stayAwake: boolean | undefined) {
    vi.spyOn(settingsService, 'getDeviceVideo').mockReturnValue(stayAwake === undefined ? undefined : { stayAwake });
    // The method without the tracker's constructor, which opens a socket.
    const tracker = Object.create(DeviceTracker.prototype) as ConnectButton;
    Object.assign(tracker, {
        params: { hostname: 'localhost', port: 8000, secure: false, pathname: '/' },
        descriptors: [descriptor],
    });
    const link = document.createElement('a');
    link.setAttribute('href', `#!action=stream&udid=${UDID}&player=webcodecs`);
    await tracker.openConnectModal(descriptor, link);
    expect(opened).toHaveLength(1);
    return opened[0]!;
}

beforeEach(() => {
    opened.length = 0;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    vi.spyOn(settingsService, 'hydrateDevice').mockResolvedValue();
    const playerClass = { playerFullName: 'webcodecs', getFitToScreenStatus: () => true } as unknown as PlayerClass;
    vi.spyOn(StreamClientScrcpy, 'getPlayers').mockReturnValue([playerClass]);
    vi.spyOn(StreamClientScrcpy, 'createPlayer').mockReturnValue({
        getVideoSettings: () => new VideoSettings({ bitrate: 0, maxFps: 0, iFrameInterval: 2 }),
        setVideoSettings() {},
    } as unknown as BasePlayer);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the card's connect button and the saved stay awake choice", () => {
    it('on: the stream is opened with it', async () => {
        const params = await connect(true);
        expect(params.udid).toBe(UDID);
        expect(params.stayAwake).toBe(true);
    });

    it.each([false, undefined])('off or never saved (%s): the stream is opened without it', async (saved) => {
        expect((await connect(saved)).stayAwake).toBeUndefined();
    });
});
