// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type GoogDeviceDescriptor from '../../../../types/GoogDeviceDescriptor';
import type { ParamsStreamScrcpy } from '../../../../types/ParamsStreamScrcpy';

vi.mock('../../../client/DeviceProbeClient', () => ({
    DeviceProbeClient: {
        probe: async () => ({
            videoEncoders: ['c2.android.avc.encoder'],
            audioEncoders: [],
            width: 1080,
            height: 2400,
        }),
    },
}));

vi.mock('../../../player/webCodecsConfig', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../player/webCodecsConfig')>()),
    probeDecodeSupport: async () => true,
}));

/** What each opened stream modal was given. */
const opened = vi.hoisted(() => [] as { udid: string; stayAwake?: boolean }[]);
vi.mock('../ConnectModal', () => ({
    ConnectModal: class {
        constructor(params: { udid: string; stayAwake?: boolean }) {
            opened.push(params);
        }
    },
}));

import { waitFor } from '../../../../testSupport/waitFor';
import { settingsService } from '../../../client/SettingsService';
import type { BasePlayer, PlayerClass } from '../../../player/BasePlayer';
import { WebCodecsPlayer } from '../../../player/WebCodecsPlayer';
import { ConfigureScrcpy } from '../ConfigureScrcpy';
import type { DeviceTracker } from '../DeviceTracker';
import { StreamClientScrcpy } from '../StreamClientScrcpy';

const UDID = 'device-1';
const descriptor = {
    udid: UDID,
    'ro.build.version.sdk': '34',
    deviceKind: 'phone',
} as GoogDeviceDescriptor;
const params = { action: 'stream', udid: UDID, hostname: 'localhost', port: 8000 } as unknown as ParamsStreamScrcpy;

/** The real dialog, populated and probed, for a device whose saved choice is `stayAwake`. */
async function openDialog(stayAwake: boolean) {
    vi.spyOn(settingsService, 'getDeviceVideo').mockReturnValue({ stayAwake });
    const tracker = { getDescriptorByUdid: () => descriptor } as unknown as DeviceTracker;
    new ConfigureScrcpy(tracker, descriptor, 'Fake Phone', params);
    await waitFor(() => expect(document.querySelector('.status-ready')).not.toBeNull());
    const checkbox = document.querySelector<HTMLInputElement>('input[id^="stayAwake_"]')!;
    const label = document.querySelector<HTMLLabelElement>(`label[for="${checkbox.id}"]`)!;
    const button = (text: string) =>
        Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text)!;
    return { checkbox, label, button };
}

beforeEach(() => {
    vi.spyOn(settingsService, 'hydrateDevice').mockResolvedValue();
    vi.spyOn(WebCodecsPlayer, 'isSupported').mockReturnValue(true);
    StreamClientScrcpy.registerPlayer(WebCodecsPlayer as unknown as PlayerClass);
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('config modal: stay awake', () => {
    it('reset unticks it, and load brings the saved choice back', async () => {
        const { checkbox, button } = await openDialog(true);
        expect(checkbox.checked).toBe(true);

        button('reset').click();
        expect(checkbox.checked).toBe(false);

        button('load').click();
        expect(checkbox.checked).toBe(true);
    });

    it.each([true, false])('save stores the box as it stands (%s), not as it was saved before', async (ticked) => {
        const stored = vi.spyOn(settingsService, 'setDeviceVideo').mockReturnValue();
        const { checkbox, button } = await openDialog(!ticked);
        checkbox.checked = ticked;

        button('save').click();

        expect(stored).toHaveBeenCalledTimes(1);
        expect(stored).toHaveBeenCalledWith(UDID, expect.objectContaining({ stayAwake: ticked }));
    });

    it.each([true, false])('connect opens the stream with the box as it stands (%s)', async (ticked) => {
        // jsdom has no video decoder, so the player itself is a stand-in.
        vi.spyOn(StreamClientScrcpy, 'createPlayer').mockReturnValue({
            setVideoSettings() {},
        } as unknown as BasePlayer);
        opened.length = 0;
        const { checkbox, button } = await openDialog(!ticked);
        checkbox.checked = ticked;

        button('connect').click();

        await waitFor(() => expect(opened).toHaveLength(1));
        expect(opened[0]!.udid).toBe(UDID);
        expect(opened[0]!.stayAwake).toBe(ticked);
    });

    it('the tooltip is lowercase and does not claim the setting is for USB power only', async () => {
        const { checkbox, label } = await openDialog(false);

        expect(checkbox.checked).toBe(false);
        expect(label.title).toContain('awake');
        expect(label.title).toBe(label.title.toLowerCase());
        expect(label.title).not.toMatch(/usb/i);
    });
});
