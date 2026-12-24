import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ infos: [] as string[], warnings: [] as string[] }));

vi.mock('../Logger', () => {
    const logger = {
        info: (line: string) => void h.infos.push(line),
        warn: (line: string) => void h.warnings.push(line),
        error() {},
        debug() {},
    };
    return { Logger: { for: () => logger } };
});

import { waitFor } from '../../testSupport/waitFor';
import { _resetPendingLabelsForTest, applyPendingLabels } from '../api/pendingLabels';
import { StayAwakeManager, stayAwakeKey } from '../stayAwake';

const SERIAL = 'R58N336CRYD';
const WIFI = '10.0.0.5:5555';
const GET = 'settings get global stay_on_while_plugged_in';
const ON = 'settings put global stay_on_while_plugged_in 7';
const put = (value: string) => `settings put global stay_on_while_plugged_in ${value}`;
const DELETE = 'settings delete global stay_on_while_plugged_in';

function fakeSettings(initial: Record<string, unknown> = {}) {
    const values = new Map(Object.entries(initial));
    return {
        get: (key: string) => values.get(key),
        set: vi.fn((key: string, value: unknown) => {
            values.set(key, value);
        }),
    };
}

const SERIAL_LOOKUP = 'getprop ro.serialno';

/**
 * A phone that holds the setting, and an adb that takes a moment to answer and
 * notices when two `settings` commands for the phone overlap. It answers a
 * serial lookup at any address; those are listed in `lookups`, not `commands`.
 */
function fakePhone(value: string, serial = SERIAL) {
    const phone = {
        value,
        serial,
        /** The address of every serial lookup. */
        lookups: [] as string[],
        /** Runs before a serial lookup is answered; throw or wait in it. */
        beforeLookup: undefined as (() => Promise<void> | void) | undefined,
        /** Every `settings` command. */
        commands: [] as string[],
        addresses: [] as string[],
        running: 0,
        overlapped: false,
        /** Runs before a command is carried out; throw or wait in it. */
        before: undefined as ((cmd: string) => Promise<void> | void) | undefined,
        shell: async (address: string, cmd: string): Promise<string> => {
            if (cmd === SERIAL_LOOKUP) {
                phone.lookups.push(address);
                await phone.beforeLookup?.();
                return `${phone.serial}\n`;
            }
            phone.commands.push(cmd);
            phone.addresses.push(address);
            if (++phone.running > 1) phone.overlapped = true;
            try {
                await new Promise((resolve) => setImmediate(resolve));
                await phone.before?.(cmd);
                if (cmd === GET) return `${phone.value}\n`;
                phone.value = cmd === DELETE ? 'null' : cmd.split(' ').pop()!;
                return '';
            } finally {
                phone.running--;
            }
        },
    };
    return phone;
}

function setup(value = '0', initial: Record<string, unknown> = {}) {
    const settings = fakeSettings(initial);
    const phone = fakePhone(value);
    const deps = { settings: () => settings, adb: () => phone };
    const manager = new StayAwakeManager(deps);
    // The tracker has read the phone's serial over USB, where it is the udid too.
    trackerReads(SERIAL);
    /** Everything queued so far has run. */
    const settled = async (which = manager) => {
        // A claim is filed a few promise turns after acquire().
        await new Promise((resolve) => setImmediate(resolve));
        expect(await which.drain(120_000)).toEqual([]);
    };
    const saved = () => settings.get(stayAwakeKey(SERIAL));
    /** What the next server process starts with: the same store and phone, no memory. */
    const restarted = () => new StayAwakeManager(deps);
    return { settings, phone, manager, settled, saved, restarted };
}

/** The device tracker read `serial` on the transport at `address`. */
function trackerReads(address: string, serial = SERIAL): void {
    applyPendingLabels({} as never, address, serial);
}

beforeEach(() => {
    h.infos.length = 0;
    h.warnings.length = 0;
});

afterEach(() => {
    _resetPendingLabelsForTest();
});

describe('StayAwakeManager: turning it on and putting it back', () => {
    it('saves the current value before it changes anything, and restores it at the end', async () => {
        const { settings, phone, manager, settled, saved } = setup('3');
        phone.before = (cmd) => {
            if (cmd === ON) expect(saved()).toBe('3');
        };

        const hold = manager.acquire(SERIAL);
        await settled();
        expect(phone.commands).toEqual([GET, ON]);
        expect(settings.set).toHaveBeenCalledTimes(1);

        hold.release();
        await settled();
        expect(phone.commands).toEqual([GET, ON, put('3')]);
        expect(saved()).toBeNull();
        expect(h.warnings).toEqual([]);
        expect(h.infos).toHaveLength(2);
    });

    it('a setting that was never set is saved as unset and deleted again', async () => {
        const { phone, manager, settled, saved } = setup('null');

        const hold = manager.acquire(SERIAL);
        await settled();
        expect(phone.value).toBe('7');
        expect(saved()).toBe('null');

        hold.release();
        await settled();
        expect(phone.commands.at(-1)).toBe(DELETE);
        expect(phone.value).toBe('null');
        expect(saved()).toBeNull();
    });

    it('does not overwrite the saved original with a leaked 7', async () => {
        const { phone, manager, settled } = setup('7', { [stayAwakeKey(SERIAL)]: '0' });

        const hold = manager.acquire(SERIAL);
        await settled();
        expect(phone.commands).toEqual([ON]);

        hold.release();
        await settled();
        expect(phone.value).toBe('0');
    });

    it.each(['', 'cmd: Failure calling service settings', '7; reboot'])(
        'an answer that is no value (%j) leaves the setting alone for that session, and says so',
        async (answer) => {
            const { phone, manager, settled, saved } = setup(answer);

            const hold = manager.acquire(SERIAL);
            await settled();
            hold.release();
            await settled();

            expect(phone.commands).toEqual([GET]);
            expect(saved()).toBeUndefined();
            expect(h.warnings).toHaveLength(1);
            expect(h.warnings[0]).toContain('not turned on');
        },
    );

    it('a failed read leaves the setting alone, and does not stop the next session from trying', async () => {
        const { phone, manager, settled, saved } = setup('0');
        phone.before = () => {
            throw new Error('device offline');
        };
        const first = manager.acquire(SERIAL);
        await settled();
        expect(phone.commands).toEqual([GET]);
        expect(h.warnings).toHaveLength(1);

        phone.before = undefined;
        const second = manager.acquire(SERIAL);
        await settled();
        expect(phone.value).toBe('7');

        // The session that never held it ends: nothing to give back.
        first.release();
        await settled();
        expect(phone.value).toBe('7');

        second.release();
        await settled();
        expect(phone.value).toBe('0');
        expect(saved()).toBeNull();
    });

    it('is not turned on when the old value cannot be saved', async () => {
        const { settings, phone, manager, settled } = setup('0');
        settings.set.mockImplementation(() => {
            throw new Error('database is locked');
        });

        manager.acquire(SERIAL);
        await settled();

        expect(phone.commands).toEqual([GET]);
        expect(h.warnings).toHaveLength(1);
    });

    it('is not turned on when there is no store', async () => {
        const phone = fakePhone('0');
        const manager = new StayAwakeManager({ settings: () => undefined, adb: () => phone });

        manager.acquire(SERIAL);
        await waitFor(() => expect(h.warnings).toHaveLength(1));

        expect(phone.commands).toEqual([]);
    });

    it('leaves the saved value when the device write fails', async () => {
        const { phone, manager, settled, saved } = setup('0');
        const hold = manager.acquire(SERIAL);
        await settled();
        phone.before = () => {
            throw new Error('device offline');
        };

        hold.release();
        await settled();

        expect(saved()).toBe('0');
        expect(h.warnings).toHaveLength(1);
        expect(h.warnings[0]).toContain('could not restore');
    });

    it('a write that failed but reached the phone is still put back', async () => {
        const { phone, manager, settled, saved } = setup('0');
        phone.before = (cmd) => {
            if (cmd !== ON) return;
            phone.value = '7';
            throw new Error('adb timed out');
        };

        const hold = manager.acquire(SERIAL);
        await settled();
        hold.release();
        await settled();

        expect(phone.value).toBe('0');
        expect(saved()).toBeNull();
    });
});

describe('StayAwakeManager: several sessions on one device', () => {
    it('three holders: read once, set once, restored only by the last', async () => {
        const { phone, manager, settled } = setup('0');
        const holds = [manager.acquire(SERIAL), manager.acquire(SERIAL), manager.acquire(SERIAL)];
        await settled();
        expect(phone.commands).toEqual([GET, ON]);

        holds[1]!.release();
        holds[0]!.release();
        await settled();
        expect(phone.commands).toEqual([GET, ON]);

        holds[2]!.release();
        await settled();
        expect(phone.commands).toEqual([GET, ON, put('0')]);
    });

    it('releasing twice counts once', async () => {
        const { phone, manager, settled } = setup('0');
        const first = manager.acquire(SERIAL);
        const second = manager.acquire(SERIAL);
        await settled();

        first.release();
        first.release();
        await settled();
        expect(phone.value).toBe('7');

        second.release();
        await settled();
        expect(phone.value).toBe('0');
    });

    it('a new holder that arrives while the old value is going back is not left without it', async () => {
        const { phone, manager, settled, saved } = setup('0');
        const first = manager.acquire(SERIAL);
        await settled();
        let next: { release(): void } | undefined;
        phone.before = (cmd) => {
            if (cmd === put('0') && !next) next = manager.acquire(SERIAL);
        };

        first.release();
        await settled();
        await settled();
        expect(next).toBeDefined();
        expect(phone.value).toBe('7');
        expect(saved()).toBe('0');

        next!.release();
        await settled();
        expect(phone.value).toBe('0');
        expect(phone.overlapped).toBe(false);
    });

    it('commands for one device never overlap; another device does not wait for it', async () => {
        const settings = fakeSettings();
        const phones: Record<string, ReturnType<typeof fakePhone>> = {
            [SERIAL]: fakePhone('0'),
            OTHER0PHONE: fakePhone('0', 'OTHER0PHONE'),
        };
        trackerReads(SERIAL);
        trackerReads('OTHER0PHONE', 'OTHER0PHONE');
        const manager = new StayAwakeManager({
            settings: () => settings,
            adb: () => ({ shell: (address, cmd) => phones[address]!.shell(address, cmd) }),
        });
        const phone = phones[SERIAL]!;
        let answer: (() => void) | undefined;
        phone.before = (cmd) => (cmd === GET ? new Promise<void>((resolve) => (answer = resolve)) : undefined);
        const holds = [manager.acquire(SERIAL), manager.acquire(SERIAL)];
        await waitFor(() => expect(answer).toBeDefined());
        holds[0]!.release();
        manager.recover(SERIAL);

        // The first phone has not answered yet, and the second one is done.
        manager.acquire('OTHER0PHONE');
        await waitFor(() => expect(phones['OTHER0PHONE']!.value).toBe('7'));
        expect(phone.commands).toEqual([GET]);

        answer!();
        holds[1]!.release();
        expect(await manager.drain(120_000)).toEqual([]);
        expect(phone.overlapped).toBe(false);
        expect(phone.value).toBe('0');
    });
});

describe('StayAwakeManager: released before it was turned on', () => {
    it('released at once: the phone is never asked', async () => {
        const { phone, manager, settled } = setup('0');
        manager.acquire(SERIAL).release();
        await settled();
        expect(phone.commands).toEqual([]);
    });

    it('released while the old value is being read: nothing is changed or saved', async () => {
        const { phone, manager, settled, saved } = setup('0');
        const hold = manager.acquire(SERIAL);
        phone.before = (cmd) => {
            if (cmd === GET) hold.release();
        };
        await settled();
        expect(phone.commands).toEqual([GET]);
        expect(saved()).toBeUndefined();
    });

    it('released while it is being turned on: put back', async () => {
        const { phone, manager, settled, saved } = setup('0');
        const hold = manager.acquire(SERIAL);
        phone.before = (cmd) => {
            if (cmd === ON) hold.release();
        };
        await settled();
        expect(phone.commands).toEqual([GET, ON, put('0')]);
        expect(phone.value).toBe('0');
        expect(saved()).toBeNull();
    });

    it('released while the serial was still being read: never filed', async () => {
        const { phone, manager, settled } = setup('0');
        let sighted!: () => void;
        const hold = manager.acquire(WIFI, new Promise<void>((resolve) => (sighted = resolve)));
        hold.release();
        sighted();
        await settled();
        expect(phone.commands).toEqual([]);
        expect(phone.lookups).toEqual([]);
    });

    it('released while the phone is being asked for its serial: nothing is turned on, and no holder is left', async () => {
        const { phone, manager, settled, saved } = setup('0');
        let answer: (() => void) | undefined;
        phone.beforeLookup = () => new Promise<void>((resolve) => (answer = resolve));
        const hold = manager.acquire(WIFI);
        await waitFor(() => expect(answer).toBeDefined());

        hold.release();
        // Nothing can come of the lookup any more, so a shutdown need not wait for it.
        expect(await manager.drain(120_000)).toEqual([]);
        answer!();
        await settled();
        expect(phone.commands).toEqual([]);
        expect(saved()).toBeUndefined();

        // Were it still a holder, this session's end would not restore.
        const next = manager.acquire(SERIAL);
        await settled();
        next.release();
        await settled();
        expect(phone.commands).toEqual([GET, ON, put('0')]);
        expect(phone.value).toBe('0');
        expect(h.warnings).toEqual([]);
    });
});

describe('StayAwakeManager: one device, whatever address it is reached at', () => {
    it('is saved under the serial, and the commands go to the address', async () => {
        const { phone, manager, settled, saved } = setup('0');
        applyPendingLabels({} as never, WIFI, SERIAL);

        const hold = manager.acquire(WIFI);
        await settled();
        expect(saved()).toBe('0');
        expect(phone.addresses).toEqual([WIFI, WIFI]);

        // The transport is gone, and the serial read on it with it.
        _resetPendingLabelsForTest();
        hold.release();
        await settled();
        expect(saved()).toBeNull();
    });

    it('waits for the serial before it files the claim', async () => {
        const { manager, settled, saved } = setup('0');
        let sighted!: () => void;
        manager.acquire(WIFI, new Promise<void>((resolve) => (sighted = resolve)));
        await settled();
        expect(saved()).toBeUndefined();

        applyPendingLabels({} as never, WIFI, SERIAL);
        sighted();
        await settled();
        expect(saved()).toBe('0');
    });

    it('a session that starts before the tracker has read the serial asks the phone for it', async () => {
        const { settings, phone, manager, settled, saved } = setup('0');

        const early = manager.acquire(WIFI);
        await settled();
        expect(phone.lookups).toEqual([WIFI]);
        expect(saved()).toBe('0');
        expect(settings.get(stayAwakeKey(WIFI))).toBeUndefined();

        trackerReads(WIFI);
        const late = manager.acquire(WIFI);
        await settled();
        expect(phone.lookups).toEqual([WIFI]);

        early.release();
        await settled();
        expect(phone.value).toBe('7');
        late.release();
        await settled();
        expect(phone.value).toBe('0');
        expect(saved()).toBeNull();
    });

    // Review round 1, case 1: the Wi-Fi session was filed under its address and
    // the USB one under the serial, so the second saved our own 7.
    it.each(['wifi', 'usb'] as const)(
        'an early Wi-Fi session, then one over USB: one original, one queue, restored by the last (%s leaves first)',
        async (firstOut) => {
            const { settings, phone, manager, settled, saved } = setup('0');
            const wifi = manager.acquire(WIFI);
            await settled();
            trackerReads(WIFI);
            const usb = manager.acquire(SERIAL);
            await settled();
            expect(phone.commands).toEqual([GET, ON]);
            expect(settings.set.mock.calls).toEqual([[stayAwakeKey(SERIAL), '0']]);

            const [first, last] = firstOut === 'wifi' ? [wifi, usb] : [usb, wifi];
            first.release();
            await settled();
            expect(phone.value).toBe('7');
            expect(phone.commands).toEqual([GET, ON]);

            last.release();
            await settled();
            expect(phone.value).toBe('0');
            expect(phone.commands).toEqual([GET, ON, put('0')]);
            expect(saved()).toBeNull();
            expect(phone.overlapped).toBe(false);
        },
    );

    it('two sessions being identified at once end up as holders of one device', async () => {
        const { settings, phone, manager, settled, saved } = setup('0');
        _resetPendingLabelsForTest();
        const answers: (() => void)[] = [];
        phone.beforeLookup = () => new Promise<void>((resolve) => answers.push(resolve));
        const wifi = manager.acquire(WIFI);
        const usb = manager.acquire(SERIAL);
        await waitFor(() => expect(answers).toHaveLength(2));

        for (const answer of answers) answer();
        await settled();
        expect(phone.commands).toEqual([GET, ON]);
        expect(settings.set.mock.calls).toEqual([[stayAwakeKey(SERIAL), '0']]);

        usb.release();
        await settled();
        expect(phone.value).toBe('7');
        wifi.release();
        await settled();
        expect(phone.commands).toEqual([GET, ON, put('0')]);
        expect(phone.value).toBe('0');
        expect(saved()).toBeNull();
        expect(phone.overlapped).toBe(false);
    });
});

describe('StayAwakeManager: a phone that cannot be told from others is left alone', () => {
    it.each(['', 'unknown', '0123456789ABCDEF', 'EMULATOR37X1X11X0'])(
        'its serial is %j: no setting is read or changed, and the log says why, once',
        async (serial) => {
            const { settings, phone, manager, settled } = setup('0');
            phone.serial = serial;

            const hold = manager.acquire(WIFI);
            await settled();
            hold.release();
            await settled();

            expect(phone.lookups).toEqual([WIFI]);
            expect(phone.commands).toEqual([]);
            expect(settings.set).not.toHaveBeenCalled();
            expect(h.warnings).toHaveLength(1);
            expect(h.warnings[0]).toContain(WIFI);
            expect(h.warnings[0]).toContain('not turned on');
            expect(h.warnings[0]).toContain(JSON.stringify(serial));
        },
    );

    it('it does not answer: the same', async () => {
        const { settings, phone, manager, settled } = setup('0');
        phone.beforeLookup = () => {
            throw new Error('device offline');
        };

        manager.acquire(WIFI);
        await settled();

        expect(phone.commands).toEqual([]);
        expect(settings.set).not.toHaveBeenCalled();
        expect(h.warnings).toHaveLength(1);
        expect(h.warnings[0]).toContain('device offline');
    });

    it('a shared serial the connect route noted for the address does not count either', async () => {
        const { settings, phone, manager, settled } = setup('0');
        phone.serial = '0123456789ABCDEF';
        trackerReads(WIFI, '0123456789ABCDEF');

        manager.acquire(WIFI);
        manager.recover(WIFI);
        await settled();

        expect(phone.commands).toEqual([]);
        expect(settings.set).not.toHaveBeenCalled();
        expect(h.warnings).toHaveLength(1);
    });
});

describe('StayAwakeManager: recovering what an earlier session left', () => {
    it('restores the value and clears the saved key', async () => {
        const { phone, manager, settled, saved } = setup('7', { [stayAwakeKey(SERIAL)]: '0' });

        manager.recover(SERIAL);
        await settled();

        expect(phone.commands).toEqual([put('0')]);
        expect(saved()).toBeNull();
        expect(h.infos).toHaveLength(1);
    });

    // Review round 1, case 2: the value was saved under the Wi-Fi address, where
    // nobody looked for it once the serial was known.
    it.each(['the same server', 'a restarted server'])(
        'an early Wi-Fi session whose restore failed is recovered at the same address by %s',
        async (by) => {
            const { phone, manager, settled, saved, restarted } = setup('0');
            const hold = manager.acquire(WIFI);
            await settled();
            phone.before = () => {
                throw new Error('device offline');
            };
            hold.release();
            await settled();
            expect(phone.value).toBe('7');
            expect(saved()).toBe('0');

            phone.before = undefined;
            trackerReads(WIFI);
            const recovering = by === 'the same server' ? manager : restarted();
            recovering.recover(WIFI);
            await settled(recovering);

            expect(phone.value).toBe('0');
            expect(saved()).toBeNull();
        },
    );

    it('does nothing at an address whose serial is not known', async () => {
        const { phone, manager, settled, saved } = setup('7', { [stayAwakeKey(SERIAL)]: '0' });
        manager.recover(WIFI);
        await settled();
        expect(phone.commands).toEqual([]);
        expect(phone.lookups).toEqual([]);
        expect(saved()).toBe('0');
    });

    it('nothing saved means no adb command', async () => {
        const { phone, manager, settled } = setup('3', { [stayAwakeKey('OTHER0PHONE')]: '0' });
        manager.recover(SERIAL);
        await settled();
        expect(phone.commands).toEqual([]);
    });

    it('ignores non-numeric values rather than shelling them out', async () => {
        const { phone, manager, settled } = setup('7', { [stayAwakeKey(SERIAL)]: '7; rm -rf /' });
        manager.recover(SERIAL);
        await settled();
        expect(phone.commands).toEqual([]);
    });

    it('nothing saved leaves no trace, however often it is asked', async () => {
        const { settings, manager, settled } = setup('3');
        for (let i = 0; i < 5; i++) manager.recover(SERIAL);
        expect((manager as unknown as { devices: Map<string, unknown> }).devices.size).toBe(0);
        await settled();
        expect(settings.set).not.toHaveBeenCalled();
        expect([...h.infos, ...h.warnings]).toEqual([]);
    });

    it('a phone that refuses is asked again every time, and warned about once until it gives in', async () => {
        const { phone, manager, settled, saved } = setup('7', { [stayAwakeKey(SERIAL)]: '0' });
        const refuse = () => {
            throw new Error('SecurityException');
        };
        phone.before = refuse;
        for (let i = 0; i < 4; i++) {
            manager.recover(SERIAL);
            await settled();
        }
        expect(phone.commands).toHaveLength(4);
        expect(h.warnings).toHaveLength(1);
        expect(saved()).toBe('0');

        phone.before = undefined;
        manager.recover(SERIAL);
        await settled();
        expect(phone.value).toBe('0');
        expect(saved()).toBeNull();

        // A new failure is a new streak.
        const hold = manager.acquire(SERIAL);
        await settled();
        phone.before = refuse;
        hold.release();
        await settled();
        manager.recover(SERIAL);
        await settled();
        expect(h.warnings).toHaveLength(2);
    });

    it('a saved value that cannot be cleared is one streak as well', async () => {
        const { settings, phone, manager, settled } = setup('7', { [stayAwakeKey(SERIAL)]: '0' });
        settings.set.mockImplementation(() => {
            throw new Error('database is locked');
        });
        for (let i = 0; i < 3; i++) {
            manager.recover(SERIAL);
            await settled();
        }
        expect(phone.value).toBe('0');
        expect(h.warnings).toHaveLength(1);
    });

    it('a session that turns it on again ends the streak too', async () => {
        const { phone, manager, settled } = setup('0');
        for (let i = 0; i < 2; i++) {
            phone.before = undefined;
            const hold = manager.acquire(SERIAL);
            await settled();
            phone.before = () => {
                throw new Error('device offline');
            };
            hold.release();
            await settled();
        }
        expect(h.warnings).toHaveLength(2);
    });

    it('a settings store that throws does not reach the caller, and is warned about once', async () => {
        const phone = fakePhone('7');
        const manager = new StayAwakeManager({
            settings: () => {
                throw new Error('database is not open');
            },
            adb: () => phone,
        });
        trackerReads(SERIAL);
        for (let i = 0; i < 3; i++) expect(() => manager.recover(SERIAL)).not.toThrow();
        expect(await manager.drain(120_000)).toEqual([]);
        expect(phone.commands).toEqual([]);
        expect(h.warnings).toHaveLength(1);
    });

    it('does nothing while a session holds the device', async () => {
        const { phone, manager, settled, saved } = setup('0');
        manager.acquire(SERIAL);
        await settled();

        manager.recover(SERIAL);
        await settled();

        expect(phone.value).toBe('7');
        expect(saved()).toBe('0');
    });
});

describe('StayAwakeManager.drain', () => {
    it('names the device whose step has not finished when the time is up', async () => {
        const { phone, manager, settled } = setup('0');
        const hold = manager.acquire(SERIAL);
        await settled();
        let answer!: () => void;
        phone.before = () => new Promise<void>((resolve) => (answer = resolve));
        hold.release();
        await waitFor(() => expect(answer).toBeDefined());

        expect(await manager.drain(1)).toEqual([SERIAL]);

        answer();
        await settled();
    });
});
