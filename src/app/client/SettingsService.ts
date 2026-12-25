async function ok(res: Response): Promise<Response> {
    if (!res.ok) throw new Error(`settings request failed: HTTP ${res.status}`);
    return res;
}

/**
 * Tries a device-settings request gets while the server answers 503 (M11 fix
 * 1): the device on the transport has not reported its serial yet, and the
 * server will not file the device's settings under the transport meanwhile.
 * Each wait follows `Retry-After`, capped at `DEVICE_RETRY_CAP_MS`.
 */
export const DEVICE_SETTINGS_ATTEMPTS = 4;
/**
 * Keys one hydrateDevice call asks for when the udid's binding keeps changing
 * under it. A real change happens once or twice (no serial yet, then the
 * serial); this only stops a binding that never settles.
 */
export const HYDRATE_ATTEMPTS = 5;
const DEVICE_RETRY_DEFAULT_MS = 1000;
const DEVICE_RETRY_CAP_MS = 5000;

function retryAfterMs(res: Response): number {
    const raw = res.headers?.get?.('Retry-After');
    const seconds = raw == null ? Number.NaN : Number(raw);
    if (!Number.isFinite(seconds) || seconds < 0) return DEVICE_RETRY_DEFAULT_MS;
    return Math.min(seconds * 1000, DEVICE_RETRY_CAP_MS);
}

/**
 * A device-settings request, retried while the server answers 503 and at most
 * `DEVICE_SETTINGS_ATTEMPTS` times. Every retry is logged, and the last 503 is
 * thrown with what it means, so a setting that could not be saved is never
 * dropped in silence.
 */
async function deviceRequest(key: string, init?: RequestInit): Promise<Response> {
    const url = `/api/settings/device?udid=${encodeURIComponent(key)}`;
    for (let attempt = 1; ; attempt++) {
        const res = await fetch(url, init);
        if (res.status !== 503) return ok(res);
        if (attempt >= DEVICE_SETTINGS_ATTEMPTS) {
            throw new Error(
                `device settings for ${key} are unavailable: the device has not reported its serial ` +
                    `(HTTP 503 after ${attempt} attempts)`,
            );
        }
        const wait = retryAfterMs(res);
        console.warn('[SettingsService] device settings not ready (serial not read yet); retrying', {
            key,
            retry: attempt,
            of: DEVICE_SETTINGS_ATTEMPTS - 1,
            waitMs: wait,
        });
        await new Promise((r) => setTimeout(r, wait));
    }
}

// Shape stored under device scope 'video'.
export interface StoredVideo {
    settings?: Record<string, unknown> | undefined; // raw VideoSettings JSON
    fit?: boolean | undefined;
    /**
     * The explicitly chosen video codec (h264/h265/av1/vp8/vp9). Kept beside
     * `settings` because VideoSettings has no codec field of its own, so
     * without it a saved vp8/vp9 choice was lost and the next dialog reset to
     * the first available codec.
     */
    codec?: string | undefined;
    /**
     * Keep the device awake during a stream, on any charger. Opt-in, like
     * scrcpy's `--stay-awake`; saved with the rest of the config-stream
     * settings so the card's connect button honors it too.
     */
    stayAwake?: boolean | undefined;
}

// Scope 'audio' is typed as Record<string,unknown> at the service boundary to
// keep this module dependency-light (avoids importing AudioSettingsStore which
// would create a cycle). Callers validate the shape before use.

export class SettingsService {
    private globalCache: Record<string, unknown> | null = null;
    // null  = not hydrated yet → sync accessors fall back to defaults
    // object = hydrated (may be {} for a fresh device)
    private readonly deviceCache = new Map<string, Record<string, unknown>>();
    // Deduplicates concurrent hydrateDevice() calls for the same udid so only
    // one GET is issued even if multiple callers race before the first resolves.
    private readonly pendingHydrations = new Map<string, Promise<boolean>>();
    // adb transport udid -> the device's real serial (M11). Stream settings are
    // keyed by the serial, so one device keeps one set across USB, Wi-Fi and IP
    // changes; every device accessor below maps its udid through `keyFor`.
    private readonly serialByUdid = new Map<string, string>();
    // How often each udid's key has changed (bindingOf).
    private readonly bindings = new Map<string, number>();
    // Writes to a key whose saved settings have not been read yet. Kept apart
    // from deviceCache, where an entry means "read", and laid over the answer
    // when it comes, so a late answer never undoes what the user just chose.
    private readonly unmergedWrites = new Map<string, Record<string, unknown>>();
    // Per udid and per key, settles once every write made through it has been answered.
    private readonly writesOut = new Map<string, Promise<unknown>>();
    // Addresses written to while no serial was bound to them.
    private readonly writtenAtAddress = new Set<string>();

    /**
     * Record that the device on transport `udid` has serial `serial`, so its
     * settings are read and written under the serial. The device list calls
     * this for every descriptor. An empty serial (not read yet) drops the
     * binding, so a transport address DHCP has handed to another device never
     * reads the previous device's settings. An unbound udid is used as it is:
     * the server resolves a transport it has read a serial on (a stream opened
     * from a direct link).
     */
    bindSerial(udid: string, serial: string): void {
        const before = this.keyFor(udid);
        if (serial) this.serialByUdid.set(udid, serial);
        else this.serialByUdid.delete(udid);
        if (this.keyFor(udid) === before) return;
        this.bindings.set(udid, this.bindingOf(udid) + 1);
        // The server files a write made under the bare address with the serial
        // it reads there, so what this page holds for the serial can be behind.
        if (this.writtenAtAddress.delete(udid)) {
            const out = this.writesOut.get(udid);
            if (out) this.holdReads(serial, out);
            this.readAgain(serial);
        }
        // What was read or written under the address itself was some device's
        // that was on it: the next one there must not be shown it.
        this.deviceCache.delete(udid);
        this.unmergedWrites.delete(udid);
        this.pendingHydrations.delete(udid);
    }

    /** Have `serial` read from the server again, by every connection to that device. */
    private readAgain(serial: string): void {
        this.deviceCache.delete(serial);
        this.pendingHydrations.delete(serial);
        for (const [udid, bound] of this.serialByUdid) {
            if (bound === serial) this.bindings.set(udid, this.bindingOf(udid) + 1);
        }
    }

    /**
     * Changes whenever `udid` starts to mean another device key, or what was
     * read under its key is out of date. A reader that keeps settings on screen
     * compares it to know when to hydrate again.
     */
    bindingOf(udid: string): number {
        return this.bindings.get(udid) ?? 0;
    }

    private keyFor(udid: string): string {
        return this.serialByUdid.get(udid) ?? udid;
    }

    // ── existing async surface (keys mapped through keyFor since M11) ──

    async loadGlobal(): Promise<Record<string, unknown>> {
        if (!this.globalCache) {
            const res = await ok(await fetch('/api/settings'));
            this.globalCache = (await res.json()) as Record<string, unknown>;
        }
        return this.globalCache;
    }

    async patchGlobal(patch: Record<string, unknown>): Promise<void> {
        const res = await ok(
            await fetch('/api/settings', {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(patch),
            }),
        );
        this.globalCache = (await res.json()) as Record<string, unknown>;
    }

    async getDevice(udid: string): Promise<Record<string, unknown>> {
        return this.fetchDevice(this.keyFor(udid));
    }

    async patchDevice(udid: string, patch: Record<string, unknown>): Promise<void> {
        return this.sendDevicePatch(this.keyFor(udid), patch);
    }

    private async fetchDevice(key: string): Promise<Record<string, unknown>> {
        const res = await deviceRequest(key);
        return (await res.json()) as Record<string, unknown>;
    }

    private async sendDevicePatch(key: string, patch: Record<string, unknown>): Promise<void> {
        await deviceRequest(key, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
        });
    }

    async reset(): Promise<void> {
        await ok(await fetch('/api/settings/reset', { method: 'POST' }));
    }

    // ── NEW: synchronous global accessor (read-after-loadGlobal) ──

    /** Returns the cached global object, or {} if loadGlobal() has not resolved yet. */
    getGlobalCached(): Record<string, unknown> {
        return this.globalCache ?? {};
    }

    // ── NEW: device hydration + sync scoped accessors ──

    /**
     * Hydrate the per-device cache for the given udid. Idempotent: the first
     * hydrate is authoritative. A later re-GET could return a stale value and
     * clobber a setting the user just wrote (whose fire-and-forget PATCH may not
     * have landed yet). Sequential re-calls are no-ops; concurrent calls for the
     * same udid share one in-flight GET rather than issuing duplicates.
     *
     * The serial can be bound while the request is out. When this resolves, the
     * key the udid has THEN is hydrated: it is asked for on its own, never
     * filled from the old key's answer, since an address can pass to another
     * device. Rejects when the key changes `HYDRATE_ATTEMPTS` times in a row.
     */
    async hydrateDevice(udid: string): Promise<void> {
        for (let attempt = 1; attempt <= HYDRATE_ATTEMPTS; attempt++) {
            const key = this.keyFor(udid);
            if (this.deviceCache.has(key)) return; // once-guard: first hydrate wins
            try {
                await this.hydrateKey(udid, key);
            } catch (err) {
                if (this.keyFor(udid) === key) throw err;
            }
        }
        if (this.deviceCache.has(this.keyFor(udid))) return;
        throw new Error(`device settings for ${udid} are unavailable: the device on it kept changing`);
    }

    /**
     * One GET for `key`, shared by concurrent callers. False when its answer
     * was dropped, because the address it asked about was bound meanwhile.
     */
    private hydrateKey(udid: string, key: string): Promise<boolean> {
        const inflight = this.pendingHydrations.get(key);
        if (inflight) return inflight;
        // A write made through this udid, maybe under its previous key, or to
        // this key through another udid, is filed first, so the answer has it.
        const p: Promise<boolean> = Promise.all([this.writesOut.get(udid), this.writesOut.get(key)])
            .then(() => this.fetchDevice(key))
            .then((saved) => {
                if (this.pendingHydrations.get(key) !== p) return false;
                const written = this.unmergedWrites.get(key);
                this.unmergedWrites.delete(key);
                const record = { ...saved, ...written };
                // The video scope is written in parts: keep the saved parts that were not.
                if (saved['video'] && written?.['video']) record['video'] = { ...saved['video'], ...written['video'] };
                this.deviceCache.set(key, record);
                return true;
            })
            .finally(() => {
                if (this.pendingHydrations.get(key) === p) this.pendingHydrations.delete(key);
            });
        this.pendingHydrations.set(key, p);
        return p;
    }

    /** What is known for `key`: the saved settings, or only the writes made before they were read. */
    private recordFor(key: string): Record<string, unknown> | undefined {
        return this.deviceCache.get(key) ?? this.unmergedWrites.get(key);
    }

    /** recordFor, created when there is none, for a write to change. */
    private writableRecord(key: string): Record<string, unknown> {
        const known = this.recordFor(key);
        if (known) return known;
        const record: Record<string, unknown> = {};
        this.unmergedWrites.set(key, record);
        return record;
    }

    /**
     * PATCH the whole video scope. The server replaces it, so a write made
     * before the saved settings were read waits for them: sent alone, it would
     * erase every saved field it does not carry.
     */
    private async sendVideo(udid: string, key: string, video: StoredVideo): Promise<void> {
        if (this.deviceCache.has(key)) return this.sendDevicePatch(key, { video });
        const read = await this.hydrateKey(udid, key).catch(() => false);
        // Without an answer to merge with, send what was written.
        return this.sendDevicePatch(key, { video: (read && this.deviceCache.get(key)?.['video']) || video });
    }

    /** Remember an outstanding write, so a read for the same udid or key waits for it. */
    private track(udid: string, key: string, sent: Promise<void>): void {
        if (key === udid) this.writtenAtAddress.add(udid);
        for (const id of new Set([udid, key])) this.holdReads(id, sent);
    }

    /** Have reads for `id`, a udid or a key, wait until `sent` settles; it never rejects. */
    private holdReads(id: string, sent: Promise<unknown>): void {
        const all: Promise<unknown> = Promise.all([this.writesOut.get(id), sent]).then(() => {
            if (this.writesOut.get(id) === all) this.writesOut.delete(id);
        });
        this.writesOut.set(id, all);
    }

    /**
     * Returns the stored video settings for the udid, or undefined when:
     * (a) the udid has never been hydrated, or (b) it was hydrated but the
     * 'video' scope is absent. Callers treat undefined as "no stored value"
     * and fall back to their existing default path.
     */
    getDeviceVideo(udid: string): StoredVideo | undefined {
        return this.recordFor(this.keyFor(udid))?.['video'] as StoredVideo | undefined;
    }

    /**
     * Returns the stored audio settings for the udid, or undefined on miss.
     * Typed as Record<string,unknown> — callers (AudioSettingsStore) validate
     * the shape via isValidStored before use.
     */
    getDeviceAudio(udid: string): Record<string, unknown> | undefined {
        return this.recordFor(this.keyFor(udid))?.['audio'] as Record<string, unknown> | undefined;
    }

    /**
     * Write-through: update the sync cache immediately, then fire-and-forget the
     * PATCH. Cache update is unconditional so a subsequent sync read reflects the
     * write even if the network is slow/offline. PATCH errors are logged, never
     * thrown (callers are sync/void).
     *
     * The stored object is merged with the current one rather than replaced:
     * both BasePlayer (settings + fit) and ConfigureScrcpy (settings + fit +
     * codec + stay-awake) write this scope, and the server replaces the whole
     * scope value on PATCH. Replacing client-side would drop whichever fields
     * the caller did not pass — which is how saving video settings used to lose
     * the codec. Undefined fields are ignored so a partial write cannot erase a
     * value.
     */
    setDeviceVideo(udid: string, video: StoredVideo): void {
        const key = this.keyFor(udid);
        const cur = this.writableRecord(key);
        const previous = (cur['video'] as StoredVideo | undefined) ?? {};
        const merged: StoredVideo = { ...previous };
        if (video.settings !== undefined) merged.settings = video.settings;
        if (video.fit !== undefined) merged.fit = video.fit;
        if (video.codec !== undefined) merged.codec = video.codec;
        if (video.stayAwake !== undefined) merged.stayAwake = video.stayAwake;
        cur['video'] = merged;
        this.track(
            udid,
            key,
            this.sendVideo(udid, key, merged).catch((e) =>
                console.error('[SettingsService] setDeviceVideo PATCH failed', e),
            ),
        );
    }

    /**
     * Write-through: update the sync cache immediately, then fire-and-forget the
     * PATCH. Cache update is unconditional so a subsequent sync read reflects the
     * write even if the network is slow/offline. PATCH errors are logged, never
     * thrown (callers are sync/void).
     */
    setDeviceAudio(udid: string, audio: Record<string, unknown>): void {
        const key = this.keyFor(udid);
        this.writableRecord(key)['audio'] = audio;
        this.track(
            udid,
            key,
            this.sendDevicePatch(key, { audio }).catch((e) =>
                console.error('[SettingsService] setDeviceAudio PATCH failed', e),
            ),
        );
    }
}

// Singleton — every call site imports THIS so caches are
// shared. A module singleton (rather than DI) is required because BasePlayer's
// static methods have no `this`-instance to thread a service reference through.
export const settingsService = new SettingsService();
