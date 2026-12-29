// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    probeMock: vi.fn().mockRejectedValue(new Error('probe aborted by test')),
    demuxerUrls: [] as string[],
}));

vi.mock('../../../client/DeviceProbeClient', () => ({
    DeviceProbeClient: {
        probe: h.probeMock,
    },
}));

vi.mock('../../../ScrcpyDemuxer', () => ({
    ScrcpyDemuxer: class {
        constructor(url: string) {
            h.demuxerUrls.push(url);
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
            return { getHolderElement: () => holder };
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

describe('StreamClientScrcpy default probe port via startStream', () => {
    let container: HTMLElement;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        h.probeMock.mockClear();
        h.demuxerUrls.length = 0;
        StreamClientScrcpy.registerPlayer(FakePlayer as unknown as PlayerClass);
        vi.spyOn(settingsService, 'hydrateDevice').mockResolvedValue();
    });

    afterEach(() => {
        container.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('probes port 443 and streams wss://:443 on default-port https:', async () => {
        vi.stubGlobal('location', {
            ...window.location,
            protocol: 'https:',
            hostname: 'stream.example.com',
            port: '',
        });

        const handle = startStream(container, 'serial-1');
        try {
            await waitFor(() => {
                expect(h.probeMock).toHaveBeenCalledTimes(1);
                expect(h.demuxerUrls.length).toBe(1);
            });
            expect(h.probeMock).toHaveBeenCalledWith('serial-1', {
                hostname: 'stream.example.com',
                port: 443,
                secure: true,
            });
            expect(h.demuxerUrls[0]).toMatch(/^wss:\/\/stream\.example\.com\//);
        } finally {
            handle.stop();
        }
    });

    it('probes port 80 and streams ws://:80 on default-port http:', async () => {
        vi.stubGlobal('location', {
            ...window.location,
            protocol: 'http:',
            hostname: 'stream.example.com',
            port: '',
        });

        const handle = startStream(container, 'serial-1');
        try {
            await waitFor(() => {
                expect(h.probeMock).toHaveBeenCalledTimes(1);
                expect(h.demuxerUrls.length).toBe(1);
            });
            expect(h.probeMock).toHaveBeenCalledWith('serial-1', {
                hostname: 'stream.example.com',
                port: 80,
                secure: false,
            });
            expect(h.demuxerUrls[0]).toMatch(/^ws:\/\/stream\.example\.com\//);
        } finally {
            handle.stop();
        }
    });
});
