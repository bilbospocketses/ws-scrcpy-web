import type { AdbClient } from './AdbClient';
import type { AppSettingsStore } from './db/AppSettingsStore';

/**
 * scrcpy's `stay_awake=true` changes a device-global setting,
 * `stay_on_while_plugged_in`, and its CleanUp restores the old value on a
 * graceful server exit. If the server is killed first (container recreated, adb
 * shell torn down), the phone keeps staying awake even after the user unticks
 * the option.
 *
 * Capture the original value before a stay-awake session and persist it in
 * `app_settings`, so the app itself can restore it:
 *  - on release, even when scrcpy-server did not exit cleanly;
 *  - at the start of the next session for that serial (including sessions that
 *    asked for stay_awake=false);
 *  - at server startup, for every device with a saved value.
 */
export const STAY_AWAKE_ORIGINAL_PREFIX = 'stayAwakeOriginal:';

type Settings = Pick<AppSettingsStore, 'get' | 'set' | 'getAll'>;
type Shell = Pick<AdbClient, 'shell'>;

export function stayAwakeKey(serial: string): string {
    return `${STAY_AWAKE_ORIGINAL_PREFIX}${serial}`;
}

function isSettingValue(value: unknown): value is string {
    return typeof value === 'string' && /^\d+$/.test(value);
}

/**
 * Return the original value for this serial, reading and saving it on first use.
 * A value already saved wins: after a leak the device says `7`, and overwriting
 * the saved original with `7` would make the leak permanent.
 */
export async function captureStayAwakeOriginal(
    settings: Settings,
    adb: Shell,
    serial: string,
): Promise<string | undefined> {
    const key = stayAwakeKey(serial);
    const saved = settings.get(key);
    if (isSettingValue(saved)) return saved;
    try {
        const raw = await adb.shell(serial, 'settings get global stay_on_while_plugged_in');
        const value = raw.trim();
        if (!isSettingValue(value)) return undefined;
        settings.set(key, value);
        return value;
    } catch {
        return undefined;
    }
}

export async function restoreStayAwakeOriginal(
    settings: Settings | undefined,
    adb: Shell,
    serial: string,
    value: string,
): Promise<boolean> {
    if (!isSettingValue(value)) return false;
    try {
        await adb.shell(serial, `settings put global stay_on_while_plugged_in ${value}`);
        settings?.set(stayAwakeKey(serial), null);
        return true;
    } catch {
        return false;
    }
}

/** Restore a value saved by an earlier session, if there is one. */
export async function restoreSavedStayAwake(settings: Settings, adb: Shell, serial: string): Promise<boolean> {
    const saved = settings.get(stayAwakeKey(serial));
    if (!isSettingValue(saved)) return false;
    return restoreStayAwakeOriginal(settings, adb, serial, saved);
}

/**
 * Startup sweep for values left by a server that was killed mid-session. A
 * device that is not connected now keeps its saved value for the next startup
 * or the next session start.
 */
export async function restoreAllSavedStayAwake(settings: Settings, adb: Shell): Promise<number> {
    let restored = 0;
    for (const [key, value] of Object.entries(settings.getAll())) {
        if (!key.startsWith(STAY_AWAKE_ORIGINAL_PREFIX) || !isSettingValue(value)) continue;
        const serial = key.slice(STAY_AWAKE_ORIGINAL_PREFIX.length);
        if (!serial) continue;
        if (await restoreStayAwakeOriginal(settings, adb, serial, value)) restored++;
    }
    return restored;
}
