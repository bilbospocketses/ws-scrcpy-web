import { describe, expect, it, vi } from 'vitest';
import {
    captureStayAwakeOriginal,
    restoreAllSavedStayAwake,
    restoreSavedStayAwake,
    restoreStayAwakeOriginal,
    STAY_AWAKE_ORIGINAL_PREFIX,
    stayAwakeKey,
} from '../stayAwake';

function fakeSettings(initial: Record<string, unknown> = {}) {
    const values = new Map(Object.entries(initial));
    return {
        get: (key: string) => values.get(key),
        set: (key: string, value: unknown) => {
            values.set(key, value);
        },
        getAll: () => Object.fromEntries(values),
        values,
    };
}

const SERIAL = 'R58N336CRYD';

describe('stayAwake capture/restore', () => {
    it('captures the current value once and reuses it', async () => {
        const settings = fakeSettings();
        const adb = { shell: vi.fn().mockResolvedValue('0\n') };

        expect(await captureStayAwakeOriginal(settings, adb, SERIAL)).toBe('0');
        expect(settings.get(stayAwakeKey(SERIAL))).toBe('0');

        adb.shell.mockResolvedValue('7\n');
        expect(await captureStayAwakeOriginal(settings, adb, SERIAL)).toBe('0');
        expect(adb.shell).toHaveBeenCalledTimes(1);
    });

    it('does not overwrite the saved original with a leaked 7', async () => {
        const settings = fakeSettings({ [stayAwakeKey(SERIAL)]: '0' });
        const adb = { shell: vi.fn().mockResolvedValue('7\n') };

        expect(await captureStayAwakeOriginal(settings, adb, SERIAL)).toBe('0');
        expect(adb.shell).not.toHaveBeenCalled();
    });

    it('restores the value and clears the saved key', async () => {
        const settings = fakeSettings({ [stayAwakeKey(SERIAL)]: '0' });
        const adb = { shell: vi.fn().mockResolvedValue('') };

        expect(await restoreSavedStayAwake(settings, adb, SERIAL)).toBe(true);
        expect(adb.shell).toHaveBeenCalledWith(SERIAL, 'settings put global stay_on_while_plugged_in 0');
        expect(settings.get(stayAwakeKey(SERIAL))).toBeNull();
    });

    it('leaves the saved value when the device write fails', async () => {
        const settings = fakeSettings({ [stayAwakeKey(SERIAL)]: '0' });
        const adb = { shell: vi.fn().mockRejectedValue(new Error('device offline')) };

        expect(await restoreSavedStayAwake(settings, adb, SERIAL)).toBe(false);
        expect(settings.get(stayAwakeKey(SERIAL))).toBe('0');
    });

    it('nothing saved means no adb write', async () => {
        const settings = fakeSettings();
        const adb = { shell: vi.fn() };

        expect(await restoreSavedStayAwake(settings, adb, SERIAL)).toBe(false);
        expect(adb.shell).not.toHaveBeenCalled();
    });

    it('ignores non-numeric values rather than shelling them out', async () => {
        const settings = fakeSettings({ [stayAwakeKey(SERIAL)]: '7; rm -rf /' });
        const adb = { shell: vi.fn() };

        expect(await restoreSavedStayAwake(settings, adb, SERIAL)).toBe(false);
        expect(await restoreStayAwakeOriginal(settings, adb, SERIAL, '0; reboot')).toBe(false);
        expect(adb.shell).not.toHaveBeenCalled();
    });

    it('startup sweep restores every saved serial and keeps the failures', async () => {
        const settings = fakeSettings({
            [`${STAY_AWAKE_ORIGINAL_PREFIX}device-a`]: '0',
            [`${STAY_AWAKE_ORIGINAL_PREFIX}device-b`]: '3',
            unrelated: 'ignore me',
        });
        const adb = {
            shell: vi.fn((serial: string) =>
                serial === 'device-a' ? Promise.resolve('') : Promise.reject(new Error('offline')),
            ),
        };

        expect(await restoreAllSavedStayAwake(settings, adb)).toBe(1);
        expect(settings.get(`${STAY_AWAKE_ORIGINAL_PREFIX}device-a`)).toBeNull();
        expect(settings.get(`${STAY_AWAKE_ORIGINAL_PREFIX}device-b`)).toBe('3');
        expect(adb.shell).not.toHaveBeenCalledWith('unrelated', expect.anything());
    });
});
