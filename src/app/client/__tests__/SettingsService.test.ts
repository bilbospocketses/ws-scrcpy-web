// Tests for the new SettingsService singleton, sync accessors, and write-through cache.
// Uses a fetch stub injected via vi.stubGlobal to avoid real network calls.

import { afterEach, describe, expect, it, vi } from 'vitest';
// We import the class (not the singleton) so each test can instantiate fresh.
// The singleton export is tested separately in the singleton test below.
import { waitFor } from '../../../testSupport/waitFor';
import type { StoredVideo } from '../SettingsService';
import { DEVICE_SETTINGS_ATTEMPTS, HYDRATE_ATTEMPTS, SettingsService } from '../SettingsService';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeOkResponse(body: unknown): Response {
    return {
        ok: true,
        status: 200,
        json: () => Promise.resolve(body),
    } as unknown as Response;
}

function makeFetchStub(handler: (url: string, init?: RequestInit) => Response): typeof fetch {
    return vi.fn((url: string, init?: RequestInit) => Promise.resolve(handler(url, init))) as unknown as typeof fetch;
}

// ---------------------------------------------------------------------------
// getGlobalCached
// ---------------------------------------------------------------------------

describe('SettingsService.getGlobalCached()', () => {
    it('returns {} before loadGlobal() has been called', () => {
        const svc = new SettingsService();
        expect(svc.getGlobalCached()).toEqual({});
    });

    it('returns the cached object after loadGlobal() resolves', async () => {
        const svc = new SettingsService();
        const stub = makeFetchStub(() => makeOkResponse({ iconSize: 24, scanSubnets: ['10.0.0.0/24'] }));
        vi.stubGlobal('fetch', stub);
        await svc.loadGlobal();
        expect(svc.getGlobalCached()).toEqual({ iconSize: 24, scanSubnets: ['10.0.0.0/24'] });
    });

    it('returns the same object reference for repeated calls (no clone)', async () => {
        const svc = new SettingsService();
        vi.stubGlobal(
            'fetch',
            makeFetchStub(() => makeOkResponse({ theme: 'dark' })),
        );
        await svc.loadGlobal();
        expect(svc.getGlobalCached()).toBe(svc.getGlobalCached());
    });
});

// ---------------------------------------------------------------------------
// hydrateDevice — once-guard + concurrent dedup (Adjustment 1 + review fix)
// ---------------------------------------------------------------------------

describe('SettingsService.hydrateDevice() — once-guard', () => {
    it('fetches device settings on first call', async () => {
        const svc = new SettingsService();
        const stub = makeFetchStub(() => makeOkResponse({ audio: { enabled: true } }));
        vi.stubGlobal('fetch', stub);

        await svc.hydrateDevice('udid-1');

        expect(stub).toHaveBeenCalledOnce();
    });

    it('does NOT issue a second GET when called again with the same udid (sequential)', async () => {
        const svc = new SettingsService();
        const stub = makeFetchStub(() => makeOkResponse({ video: { fit: true } }));
        vi.stubGlobal('fetch', stub);

        await svc.hydrateDevice('udid-2');
        await svc.hydrateDevice('udid-2'); // second call — should be a no-op

        // Only 1 fetch for the GET, not 2.
        expect(stub).toHaveBeenCalledOnce();
    });

    it('does NOT issue a second GET for concurrent calls with the same udid', async () => {
        const svc = new SettingsService();
        let getCount = 0;
        vi.stubGlobal(
            'fetch',
            vi.fn(() => {
                getCount++;
                return Promise.resolve(makeOkResponse({}));
            }),
        );

        // Fire both without awaiting in between — true concurrent callers.
        await Promise.all([svc.hydrateDevice('udid-c'), svc.hydrateDevice('udid-c')]);

        expect(getCount).toBe(1); // one GET, not two
    });

    it('hydrates different udids independently', async () => {
        const svc = new SettingsService();
        let callCount = 0;
        const stub = makeFetchStub(() => {
            callCount++;
            return makeOkResponse({});
        });
        vi.stubGlobal('fetch', stub);

        await svc.hydrateDevice('udid-a');
        await svc.hydrateDevice('udid-b');
        await svc.hydrateDevice('udid-a'); // cached — no extra fetch

        expect(callCount).toBe(2); // one GET per udid
    });
});

// ---------------------------------------------------------------------------
// getDeviceVideo / getDeviceAudio — before and after hydration
// ---------------------------------------------------------------------------

describe('SettingsService.getDeviceVideo/Audio()', () => {
    it('returns undefined for unhydrated udid', () => {
        const svc = new SettingsService();
        expect(svc.getDeviceVideo('udid-x')).toBeUndefined();
        expect(svc.getDeviceAudio('udid-x')).toBeUndefined();
    });

    it('returns undefined when hydrated but scope is absent', async () => {
        const svc = new SettingsService();
        vi.stubGlobal(
            'fetch',
            makeFetchStub(() => makeOkResponse({})),
        ); // no video / no audio
        await svc.hydrateDevice('udid-y');

        expect(svc.getDeviceVideo('udid-y')).toBeUndefined();
        expect(svc.getDeviceAudio('udid-y')).toBeUndefined();
    });

    it('returns stored video after hydration', async () => {
        const svc = new SettingsService();
        const videoData: StoredVideo = { settings: { bitRate: 4000000 }, fit: false };
        vi.stubGlobal(
            'fetch',
            makeFetchStub(() => makeOkResponse({ video: videoData })),
        );

        await svc.hydrateDevice('udid-v');
        const result = svc.getDeviceVideo('udid-v');
        expect(result).toEqual(videoData);
    });

    it('returns stored audio after hydration', async () => {
        const svc = new SettingsService();
        const audioData = { enabled: true, source: 'output', codec: 'aac' };
        vi.stubGlobal(
            'fetch',
            makeFetchStub(() => makeOkResponse({ audio: audioData })),
        );

        await svc.hydrateDevice('udid-a2');
        const result = svc.getDeviceAudio('udid-a2');
        expect(result).toEqual(audioData);
    });
});

// ---------------------------------------------------------------------------
// setDeviceVideo / setDeviceAudio — sync cache update + fire-and-forget PATCH
// ---------------------------------------------------------------------------

describe('SettingsService.setDeviceVideo()', () => {
    it('updates the sync cache immediately so getDeviceVideo reflects the write', async () => {
        const svc = new SettingsService();
        // Hydrate with empty device settings first
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(makeOkResponse({}))),
        );

        await svc.hydrateDevice('udid-sv');
        const video: StoredVideo = { settings: { bitRate: 8000000 }, fit: true };
        svc.setDeviceVideo('udid-sv', video);

        // Sync cache update must be visible immediately (before any await)
        expect(svc.getDeviceVideo('udid-sv')).toEqual(video);
    });

    it('calls patchDevice with the new video value', async () => {
        const svc = new SettingsService();
        const patchBodies: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                if (init?.method === 'PATCH') {
                    patchBodies.push(init.body as string);
                }
                return Promise.resolve(makeOkResponse({}));
            }),
        );

        await svc.hydrateDevice('udid-sv2');
        const video: StoredVideo = { fit: true };
        svc.setDeviceVideo('udid-sv2', video);

        // Flush the microtask queue so the fire-and-forget PATCH resolves
        await new Promise((r) => setTimeout(r, 0));

        expect(patchBodies).toHaveLength(1);
        const body = JSON.parse(patchBodies[0]!) as Record<string, unknown>;
        expect(body).toMatchObject({ video });
    });

    it('swallows a rejected patchDevice — does not throw', async () => {
        const svc = new SettingsService();
        let patchCallCount = 0;
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                if (init?.method === 'PATCH') {
                    patchCallCount++;
                    // Reject the PATCH
                    return Promise.reject(new Error('network error'));
                }
                return Promise.resolve(makeOkResponse({}));
            }),
        );
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        await svc.hydrateDevice('udid-sw');
        // Must not throw even though patchDevice will reject
        expect(() => svc.setDeviceVideo('udid-sw', { fit: false })).not.toThrow();

        // Wait for the background promise to settle
        await new Promise((r) => setTimeout(r, 0));

        expect(patchCallCount).toBe(1);
        expect(consoleSpy).toHaveBeenCalled();
        consoleSpy.mockRestore();
    });

    it('keeps a previously saved codec when BasePlayer writes settings + fit', async () => {
        const svc = new SettingsService();
        const patchBodies: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                if (init?.method === 'PATCH') patchBodies.push(init.body as string);
                return Promise.resolve(
                    makeOkResponse({ video: { codec: 'vp9', settings: { bitrate: 1 }, fit: true } }),
                );
            }),
        );

        await svc.hydrateDevice('udid-codec');

        // What BasePlayer.putVideoSettingsToStorage sends: no codec field.
        svc.setDeviceVideo('udid-codec', { settings: { bitrate: 2 }, fit: false });

        expect(svc.getDeviceVideo('udid-codec')).toEqual({
            codec: 'vp9',
            settings: { bitrate: 2 },
            fit: false,
        });
        await new Promise((r) => setTimeout(r, 0));
        const body = JSON.parse(patchBodies[0]!) as Record<string, unknown>;
        expect(body).toMatchObject({ video: { codec: 'vp9', settings: { bitrate: 2 }, fit: false } });
    });

    it('a codec-only write keeps the stored settings and fit', async () => {
        const svc = new SettingsService();
        vi.stubGlobal(
            'fetch',
            makeFetchStub(() => makeOkResponse({ video: { settings: { bitrate: 7 }, fit: true } })),
        );

        await svc.hydrateDevice('udid-codec-2');
        svc.setDeviceVideo('udid-codec-2', { codec: 'h265' });

        expect(svc.getDeviceVideo('udid-codec-2')).toEqual({
            settings: { bitrate: 7 },
            fit: true,
            codec: 'h265',
        });
    });

    it('keeps stayAwake when BasePlayer writes settings + fit', async () => {
        const svc = new SettingsService();
        const patchBodies: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                if (init?.method === 'PATCH') patchBodies.push(init.body as string);
                return Promise.resolve(
                    makeOkResponse({ video: { settings: { bitrate: 1 }, fit: true, stayAwake: true } }),
                );
            }),
        );

        await svc.hydrateDevice('udid-awake');
        // What BasePlayer.putVideoSettingsToStorage sends: no stayAwake field.
        svc.setDeviceVideo('udid-awake', { settings: { bitrate: 2 }, fit: false });

        expect(svc.getDeviceVideo('udid-awake')).toEqual({
            settings: { bitrate: 2 },
            fit: false,
            stayAwake: true,
        });
        await new Promise((r) => setTimeout(r, 0));
        const body = JSON.parse(patchBodies[0]!) as Record<string, unknown>;
        expect(body).toMatchObject({ video: { settings: { bitrate: 2 }, fit: false, stayAwake: true } });
    });
});

describe('SettingsService.setDeviceAudio()', () => {
    it('updates the sync cache immediately so getDeviceAudio reflects the write', async () => {
        const svc = new SettingsService();
        vi.stubGlobal(
            'fetch',
            makeFetchStub(() => makeOkResponse({})),
        );

        await svc.hydrateDevice('udid-sa');
        const audio = { enabled: true, source: 'mic', codec: 'opus' };
        svc.setDeviceAudio('udid-sa', audio);

        expect(svc.getDeviceAudio('udid-sa')).toEqual(audio);
    });

    it('calls patchDevice with the new audio value', async () => {
        const svc = new SettingsService();
        const patchBodies: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                if (init?.method === 'PATCH') {
                    patchBodies.push(init.body as string);
                }
                return Promise.resolve(makeOkResponse({}));
            }),
        );

        await svc.hydrateDevice('udid-sa2');
        const audio = { enabled: false, source: 'output', codec: 'aac' };
        svc.setDeviceAudio('udid-sa2', audio);

        await new Promise((r) => setTimeout(r, 0));

        expect(patchBodies).toHaveLength(1);
        const body = JSON.parse(patchBodies[0]!) as Record<string, unknown>;
        expect(body).toMatchObject({ audio });
    });

    it('swallows a rejected patchDevice — does not throw', async () => {
        const svc = new SettingsService();
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                if (init?.method === 'PATCH') {
                    return Promise.reject(new Error('network error'));
                }
                return Promise.resolve(makeOkResponse({}));
            }),
        );
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        await svc.hydrateDevice('udid-sw2');
        expect(() => svc.setDeviceAudio('udid-sw2', { enabled: true })).not.toThrow();

        await new Promise((r) => setTimeout(r, 0));
        expect(consoleSpy).toHaveBeenCalled();
        consoleSpy.mockRestore();
    });
});

// ---------------------------------------------------------------------------
// bindSerial — settings follow the device, not the adb transport (M11)
// ---------------------------------------------------------------------------

describe('SettingsService.bindSerial()', () => {
    const SERIAL = 'R5CN30ABCDE';
    const WIFI = '10.0.0.5:5555';
    const MOVED = '10.0.0.77:5555';

    function recordingFetch(body: Record<string, unknown> = {}) {
        const urls: string[] = [];
        const patches: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn((url: string, init?: RequestInit) => {
                urls.push(url);
                if (init?.method === 'PATCH') patches.push(url);
                return Promise.resolve(makeOkResponse(body));
            }),
        );
        return { urls, patches };
    }

    it('USB, Wi-Fi and a new IP read and write ONE set, asked for by the serial', async () => {
        const svc = new SettingsService();
        const { urls, patches } = recordingFetch({ video: { fit: true } });
        svc.bindSerial(SERIAL, SERIAL);
        svc.bindSerial(WIFI, SERIAL);
        svc.bindSerial(MOVED, SERIAL);

        await svc.hydrateDevice(SERIAL);
        await svc.hydrateDevice(WIFI);
        await svc.hydrateDevice(MOVED);
        expect(urls).toEqual([`/api/settings/device?udid=${SERIAL}`]);
        expect(svc.getDeviceVideo(WIFI)).toEqual({ fit: true });

        svc.setDeviceAudio(MOVED, { enabled: true, source: 'mic', codec: 'opus' });
        expect(svc.getDeviceAudio(SERIAL)).toEqual({ enabled: true, source: 'mic', codec: 'opus' });
        svc.setDeviceVideo(WIFI, { fit: false });
        expect(svc.getDeviceVideo(MOVED)).toEqual({ fit: false });
        await new Promise((r) => setTimeout(r, 0));
        expect(patches).toEqual([`/api/settings/device?udid=${SERIAL}`, `/api/settings/device?udid=${SERIAL}`]);
    });

    it('an empty serial (not read yet) leaves the transport as the key, and drops an earlier binding', async () => {
        const svc = new SettingsService();
        const { urls } = recordingFetch();
        svc.bindSerial(WIFI, SERIAL);
        svc.bindSerial(WIFI, '');

        await svc.hydrateDevice(WIFI);

        expect(urls).toEqual([`/api/settings/device?udid=${encodeURIComponent(WIFI)}`]);
    });

    it('a udid never bound is used as it is (a deep link with no device list)', async () => {
        const svc = new SettingsService();
        const { urls } = recordingFetch();

        await svc.getDevice(WIFI);
        await svc.patchDevice(WIFI, { video: {} });

        expect(urls).toEqual([
            `/api/settings/device?udid=${encodeURIComponent(WIFI)}`,
            `/api/settings/device?udid=${encodeURIComponent(WIFI)}`,
        ]);
    });
});

// ---------------------------------------------------------------------------
// The binding moves, or the user writes, while a hydration request is out
// ---------------------------------------------------------------------------

describe('SettingsService.hydrateDevice() while things change', () => {
    const WIFI = '10.0.0.5:5555';
    const SERIAL = 'R5CN30ABCDE';
    const OTHER = 'ZY22OTHER01';
    const keyOf = (url: string) => new URL(url, 'http://x').searchParams.get('udid') as string;

    /** Every request waits until the test answers it, in any order. */
    function heldFetch() {
        const requests: Array<{
            key: string;
            method: string;
            body: string;
            answer(body: unknown): void;
            fail(): void;
        }> = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(
                (url: string, init?: RequestInit) =>
                    new Promise<Response>((resolve, reject) => {
                        requests.push({
                            key: keyOf(url),
                            method: init?.method ?? 'GET',
                            body: (init?.body as string | undefined) ?? '',
                            answer: (body) => resolve(makeOkResponse(body)),
                            fail: () => reject(new Error('gone')),
                        });
                    }),
            ),
        );
        const asked = () => requests.map((r) => `${r.method} ${r.key}`);
        const nth = async (n: number) => {
            await waitFor(() => expect(requests.length).toBeGreaterThan(n));
            return requests[n]!;
        };
        return { asked, nth };
    }

    it('has the serial’s settings ready when the serial is bound during the request', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        const row = { video: { codec: 'vp8', fit: true }, audio: { enabled: false, source: 'mic', codec: 'aac' } };
        const hydrated = svc.hydrateDevice(WIFI);
        const first = await nth(0);
        svc.bindSerial(WIFI, SERIAL);
        first.answer(row);
        (await nth(1)).answer(row);
        await hydrated;

        expect(asked()).toEqual([`GET ${WIFI}`, `GET ${SERIAL}`]);
        expect(svc.getDeviceVideo(WIFI)).toEqual(row.video);
        expect(svc.getDeviceAudio(WIFI)).toEqual(row.audio);
    });

    it('takes nothing over from the address when it is bound to another device', async () => {
        const svc = new SettingsService();
        const { nth } = heldFetch();
        svc.bindSerial(WIFI, SERIAL);
        const hydrated = svc.hydrateDevice(WIFI);
        const first = await nth(0);
        svc.bindSerial(WIFI, OTHER);
        first.answer({ video: { codec: 'vp8' }, audio: { enabled: false } });
        (await nth(1)).answer({ video: { fit: true } });
        await hydrated;

        expect(svc.getDeviceVideo(WIFI)).toEqual({ fit: true });
        expect(svc.getDeviceAudio(WIFI)).toBeUndefined();
    });

    it('asks again for an address that lost its device, instead of reusing what it answered before', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        const before = svc.hydrateDevice(WIFI);
        (await nth(0)).answer({ video: { codec: 'vp8' } });
        await before;
        svc.bindSerial(WIFI, SERIAL);
        svc.bindSerial(WIFI, '');
        expect(svc.getDeviceVideo(WIFI)).toBeUndefined();

        const after = svc.hydrateDevice(WIFI);
        (await nth(1)).answer({ video: { fit: true } });
        await after;
        expect(asked()).toEqual([`GET ${WIFI}`, `GET ${WIFI}`]);
        expect(svc.getDeviceVideo(WIFI)).toEqual({ fit: true });
    });

    it('drops an answer for an address that was bound and unbound while it was out', async () => {
        const svc = new SettingsService();
        const { nth } = heldFetch();
        const hydrated = svc.hydrateDevice(WIFI);
        const first = await nth(0);
        svc.bindSerial(WIFI, SERIAL);
        svc.bindSerial(WIFI, '');
        first.answer({ video: { codec: 'vp8' } });
        (await nth(1)).answer({ video: { fit: true } });
        await hydrated;
        expect(svc.getDeviceVideo(WIFI)).toEqual({ fit: true });
    });

    it('follows the binding when the request for the old key fails', async () => {
        const svc = new SettingsService();
        const { nth } = heldFetch();
        const hydrated = svc.hydrateDevice(WIFI);
        const first = await nth(0);
        svc.bindSerial(WIFI, SERIAL);
        first.fail();
        (await nth(1)).answer({ video: { fit: true } });
        await hydrated;
        expect(svc.getDeviceVideo(WIFI)).toEqual({ fit: true });
    });

    it('gives up, and says why, when every answer finds another device on the address', async () => {
        const svc = new SettingsService();
        let device = 0;
        const stub = vi.fn(() => {
            svc.bindSerial(WIFI, `SERIAL${++device}`);
            return Promise.resolve(makeOkResponse({}));
        });
        vi.stubGlobal('fetch', stub);
        await expect(svc.hydrateDevice(WIFI)).rejects.toThrow(/kept changing/);
        expect(stub).toHaveBeenCalledTimes(HYDRATE_ATTEMPTS);
    });

    it('shares one request per key between callers, also after the binding moved', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        const both = Promise.all([svc.hydrateDevice(WIFI), svc.hydrateDevice(WIFI)]);
        const first = await nth(0);
        svc.bindSerial(WIFI, SERIAL);
        first.answer({});
        (await nth(1)).answer({ video: { fit: true } });
        await both;
        expect(asked()).toEqual([`GET ${WIFI}`, `GET ${SERIAL}`]);
    });

    it('keeps a write made during the request, and the saved fields it did not touch', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        const hydrated = svc.hydrateDevice(SERIAL);
        const get = await nth(0);
        svc.setDeviceVideo(SERIAL, { fit: false });
        svc.setDeviceAudio(SERIAL, { enabled: false });
        expect(svc.getDeviceVideo(SERIAL)).toEqual({ fit: false });
        get.answer({
            video: { codec: 'vp8', fit: true },
            audio: { enabled: true, source: 'mic' },
            other: 1,
        });
        await hydrated;
        expect(svc.getDeviceVideo(SERIAL)).toEqual({ codec: 'vp8', fit: false });
        expect(svc.getDeviceAudio(SERIAL)).toEqual({ enabled: false });
        // The server replaces a whole scope, so the video write goes out whole.
        const patches = [await nth(1), await nth(2)].map((r) => JSON.parse(r.body) as unknown);
        expect(patches).toEqual([{ audio: { enabled: false } }, { video: { codec: 'vp8', fit: false } }]);
        expect(asked()).toEqual([`GET ${SERIAL}`, `PATCH ${SERIAL}`, `PATCH ${SERIAL}`]);
    });

    it('a write before any request neither drops saved fields nor stands in for the saved settings', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        svc.setDeviceVideo(SERIAL, { fit: false });
        const get = await nth(0);
        const hydrated = svc.hydrateDevice(SERIAL);
        get.answer({ video: { codec: 'vp8', fit: true }, audio: { enabled: false } });
        await hydrated;
        expect(svc.getDeviceVideo(SERIAL)).toEqual({ codec: 'vp8', fit: false });
        expect(svc.getDeviceAudio(SERIAL)).toEqual({ enabled: false });
        expect(JSON.parse((await nth(1)).body)).toEqual({ video: { codec: 'vp8', fit: false } });
        expect(asked()).toEqual([`GET ${SERIAL}`, `PATCH ${SERIAL}`]);
    });

    it('still sends a write when the saved settings cannot be read', async () => {
        const svc = new SettingsService();
        const { nth } = heldFetch();
        svc.setDeviceVideo(SERIAL, { fit: false });
        (await nth(0)).fail();
        expect(JSON.parse((await nth(1)).body)).toEqual({ video: { fit: false } });
    });

    it('reads a serial again after writes made while its address was unbound', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        const USB = SERIAL;
        svc.bindSerial(USB, SERIAL);
        svc.bindSerial(WIFI, SERIAL);
        const first = svc.hydrateDevice(WIFI);
        (await nth(0)).answer({ video: { codec: 'h264' }, audio: { enabled: true } });
        await first;
        const usbBinding = svc.bindingOf(USB);

        svc.bindSerial(WIFI, '');
        svc.setDeviceAudio(WIFI, { enabled: false });
        svc.bindSerial(WIFI, SERIAL);
        // Whoever shows this device over its other connection has to read again too.
        expect(svc.bindingOf(USB)).not.toBe(usbBinding);
        const second = svc.hydrateDevice(WIFI);
        (await nth(1)).answer({});
        (await nth(2)).answer({ video: { codec: 'h264' }, audio: { enabled: false } });
        await second;
        expect(asked()).toEqual([`GET ${SERIAL}`, `PATCH ${WIFI}`, `GET ${SERIAL}`]);
        expect(svc.getDeviceAudio(WIFI)).toEqual({ enabled: false });
    });

    it('waits for the write also when another connection asks for the serial', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        svc.bindSerial(SERIAL, SERIAL);
        svc.setDeviceAudio(WIFI, { enabled: false });
        svc.bindSerial(WIFI, SERIAL);
        const hydrated = svc.hydrateDevice(SERIAL);
        // Time enough for a read that does not wait to go out.
        await new Promise((r) => setTimeout(r, 0));
        expect(asked()).toEqual([`PATCH ${WIFI}`]);
        (await nth(0)).answer({});
        (await nth(1)).answer({ audio: { enabled: false } });
        await hydrated;
        expect(asked()).toEqual([`PATCH ${WIFI}`, `GET ${SERIAL}`]);
    });

    it('asks nothing more when an address without writes loses its serial and gets it back', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        svc.bindSerial(WIFI, SERIAL);
        const first = svc.hydrateDevice(WIFI);
        (await nth(0)).answer({ video: { codec: 'vp8' } });
        await first;
        // A write under the serial is no reason either: the page already has it.
        svc.setDeviceAudio(WIFI, { enabled: false });
        (await nth(1)).answer({});
        svc.bindSerial(WIFI, '');
        svc.bindSerial(WIFI, SERIAL);
        await svc.hydrateDevice(WIFI);
        expect(asked()).toEqual([`GET ${SERIAL}`, `PATCH ${SERIAL}`]);
        expect(svc.getDeviceVideo(WIFI)).toEqual({ codec: 'vp8' });
        expect(svc.getDeviceAudio(WIFI)).toEqual({ enabled: false });
    });

    it('asks for the serial only once a write made under the address has been filed', async () => {
        const svc = new SettingsService();
        const { asked, nth } = heldFetch();
        const hydrated = svc.hydrateDevice(WIFI);
        const get = await nth(0);
        svc.setDeviceVideo(WIFI, { codec: 'vp9' });
        svc.bindSerial(WIFI, SERIAL);
        get.answer({ video: { codec: 'vp8', fit: true } });
        const patch = await nth(1);
        expect(asked()).toEqual([`GET ${WIFI}`, `PATCH ${WIFI}`]);
        expect(JSON.parse(patch.body)).toEqual({ video: { codec: 'vp9' } });
        patch.answer({});
        // The server filed it under the serial it read on that address.
        (await nth(2)).answer({ video: { codec: 'vp9' } });
        await hydrated;
        expect(asked()).toEqual([`GET ${WIFI}`, `PATCH ${WIFI}`, `GET ${SERIAL}`]);
        expect(svc.getDeviceVideo(WIFI)).toEqual({ codec: 'vp9' });
    });
});

// ---------------------------------------------------------------------------
// 503 while the device's serial is read — bounded, visible retry (M11 fix 1)
// ---------------------------------------------------------------------------

describe('SettingsService device requests while the server reads the serial', () => {
    const WIFI = '10.0.0.5:5555';

    function busy(retryAfter = '0'): Response {
        return {
            ok: false,
            status: 503,
            headers: { get: (h: string) => (h.toLowerCase() === 'retry-after' ? retryAfter : null) },
            json: () => Promise.resolve({ error: 'serial not read yet' }),
        } as unknown as Response;
    }

    it('retries a 503 and takes the answer that follows, logging each retry', async () => {
        const svc = new SettingsService();
        const answers = [busy(), busy(), makeOkResponse({ video: { fit: true } })];
        const stub = vi.fn(() => Promise.resolve(answers.shift()!));
        vi.stubGlobal('fetch', stub);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await svc.hydrateDevice(WIFI);

        expect(stub).toHaveBeenCalledTimes(3);
        expect(warn).toHaveBeenCalledTimes(2);
        expect(svc.getDeviceVideo(WIFI)).toEqual({ fit: true });
    });

    it('a PATCH is retried too, so the write lands once the serial is read', async () => {
        const svc = new SettingsService();
        const answers = [busy(), makeOkResponse({})];
        const methods: (string | undefined)[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init?: RequestInit) => {
                methods.push(init?.method);
                return Promise.resolve(answers.shift()!);
            }),
        );
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await svc.patchDevice(WIFI, { video: { fit: true } });

        expect(methods).toEqual(['PATCH', 'PATCH']);
    });

    it('gives up after DEVICE_SETTINGS_ATTEMPTS and says why, never silently', async () => {
        const svc = new SettingsService();
        const stub = vi.fn(() => Promise.resolve(busy()));
        vi.stubGlobal('fetch', stub);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await expect(svc.patchDevice(WIFI, { video: { fit: true } })).rejects.toThrow(/has not reported its serial/);
        expect(stub).toHaveBeenCalledTimes(DEVICE_SETTINGS_ATTEMPTS);
    });

    it('any other error is not retried', async () => {
        const svc = new SettingsService();
        const stub = vi.fn(() => Promise.resolve({ ok: false, status: 500 } as unknown as Response));
        vi.stubGlobal('fetch', stub);

        await expect(svc.getDevice(WIFI)).rejects.toThrow('HTTP 500');
        expect(stub).toHaveBeenCalledOnce();
    });
});

// ---------------------------------------------------------------------------
// Singleton export
// ---------------------------------------------------------------------------

describe('settingsService singleton', () => {
    it('is exported and is an instance of SettingsService', async () => {
        const { settingsService } = await import('../SettingsService');
        expect(settingsService).toBeInstanceOf(SettingsService);
    });
});

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
