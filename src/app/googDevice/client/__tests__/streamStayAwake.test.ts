// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #1020: the "stay awake" choice has to reach the server. The option was saved,
 * passed to startStream and serialized by applyStreamParams, each with its own
 * test, and still never left the browser: StreamClientScrcpy builds the stream
 * URL from a hand-written list of fields and this one was not in it. These
 * tests read the URL the real client opens; only the socket, the player and the
 * toolbox are faked.
 */

const h = vi.hoisted(() => ({ urls: [] as string[] }));

vi.mock('../../../ScrcpyDemuxer', () => ({
    ScrcpyDemuxer: class {
        constructor(url: string) {
            h.urls.push(url);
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
        createToolBox: () => {
            const holder = document.createElement('div');
            return { getHolderElement: () => holder, setTakesControl: () => {} };
        },
    },
}));

vi.mock('../../../interactionHandler/FeaturedInteractionHandler', () => ({
    FeaturedInteractionHandler: class {
        release(): void {}
        setDpadMode(): void {}
    },
}));

vi.mock('../../../player/webCodecsConfig', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../player/webCodecsConfig')>()),
    probeDecodeSupport: async () => true,
}));

import { waitFor } from '../../../../testSupport/waitFor';
import { settingsService } from '../../../client/SettingsService';
import type { PlayerClass } from '../../../player/BasePlayer';
import { startStream } from '../../../public/startStream';
import type { StartStreamOptions } from '../../../public/types';
import VideoSettings from '../../../VideoSettings';
import { StreamClientScrcpy } from '../StreamClientScrcpy';

class FakePlayer {
    public static playerFullName = 'webcodecs';
    public static playerCodeName = 'webcodecs';
    public static storageKeyPrefix = 'fake';
    public static isSupported(): boolean {
        return true;
    }
    public static getFitToScreenStatus(): boolean {
        return true;
    }
    on(): void {}
    getVideoSettings(): VideoSettings {
        return new VideoSettings({
            bitrate: 8000000,
            maxFps: 30,
            iFrameInterval: 2,
            bounds: null,
            sendFrameMeta: false,
            lockedVideoOrientation: -1,
        });
    }
    setParent(): void {}
    pause(): void {}
    stop(): void {}
    setVideoSettings(): void {}
    getName(): string {
        return 'fake';
    }
}

/** The query of the stream URL the client opens for these options. */
async function openedWith(options: StartStreamOptions): Promise<URLSearchParams> {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const handle = startStream(container, 'device-1', { codec: 'h264', ...options });
    await waitFor(() => expect(h.urls).toHaveLength(1));
    handle.stop();
    return new URL(h.urls[0]!).searchParams;
}

beforeEach(() => {
    h.urls.length = 0;
    StreamClientScrcpy.registerPlayer(FakePlayer as unknown as PlayerClass);
    vi.spyOn(settingsService, 'hydrateDevice').mockResolvedValue();
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the stream URL carries the stay awake choice', () => {
    it('asks the server to keep the device awake when the option is on', async () => {
        const query = await openedWith({ stayAwake: true });
        expect(query.get('udid')).toBe('device-1');
        expect(query.get('stayAwake')).toBe('true');
    });

    it('says nothing about it when the option is off or absent', async () => {
        const query = await openedWith({});
        expect(query.get('udid')).toBe('device-1');
        expect(query.has('stayAwake')).toBe(false);
    });
});
