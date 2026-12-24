import { isUniqueSerial } from '../common/deviceSerial';
import { AdbClient } from './AdbClient';
import { serialReadOn } from './api/pendingLabels';
import { Config } from './Config';
import type { AppSettingsStore } from './db/AppSettingsStore';
import { Logger } from './Logger';

/**
 * "Stay awake" (#1020): while a stream that asked for it is open, Android's
 * global `stay_on_while_plugged_in` is on for the device; when the last such
 * stream ends, the device's own value goes back.
 *
 * THE APP OWNS THE SETTING, and scrcpy-server is never given `stay_awake`. Its
 * cleanup restores the setting when ITS session ends, which would undo it for a
 * second viewer still watching, and its cleanup does not run at all below
 * Android 9, where the app starts it with `cleanup=false`.
 *
 * The original value is saved in `app_settings` before the setting is changed,
 * and cleared only once it is back on the device. So a server that is killed,
 * or a device that drops off mid-stream, leaves a record: `recover` puts the
 * value back when the device is next seen (ControlCenter calls it).
 *
 * Everything is keyed by the device's real serial, and only by it, because one
 * phone can be connected over USB and Wi-Fi at once and keeps its serial when
 * its address changes. The setting is never changed before the serial is known:
 * a value saved under an address would not be found by the phone's other
 * sessions, which would save our own 7 as the original, nor by `recover`. A
 * device with no serial of its own is left alone. Commands still go to the
 * address the caller is using.
 */
const SETTING = 'stay_on_while_plugged_in';
/** AC (1), USB (2) and wireless (4) chargers together. */
const ON_ANY_CHARGER = '7';
/** What `settings get` prints for a setting that was never set. */
const UNSET = 'null';

const KEY_PREFIX = 'stayAwakeOriginal:';

type Settings = Pick<AppSettingsStore, 'get' | 'set'>;
type Shell = Pick<AdbClient, 'shell'>;

export interface StayAwakeDeps {
    /** The store the originals are saved in; undefined while there is none. */
    settings: () => Settings | undefined;
    adb: () => Shell;
}

/** One session's claim on a device staying awake. */
export interface StayAwakeHold {
    /** Give the claim up. Safe to call at any moment, and more than once. */
    release(): void;
}

interface DeviceState {
    readonly key: string;
    readonly holders: Set<StayAwakeHold>;
    /** The setting has been turned on for the current holders. */
    on: boolean;
    /** The end of this device's queue: its steps run strictly one at a time. */
    tail: Promise<void>;
    /** Steps queued or running. */
    pending: number;
}

export function stayAwakeKey(serial: string): string {
    return `${KEY_PREFIX}${serial}`;
}

/**
 * A value that may be saved, and later written back through `adb shell`: a
 * number, or Android's word for unset. Nothing else is ever put in a command.
 */
function isOriginal(value: unknown): value is string {
    return typeof value === 'string' && (value === UNSET || /^\d+$/.test(value));
}

/**
 * The serial already read on the transport at `udid`, if it names one device.
 * Checked here because the connect route notes any serial the device reports,
 * placeholders that many devices share included.
 */
function knownSerial(udid: string): string | undefined {
    const serial = serialReadOn(udid);
    return isUniqueSerial(serial) ? serial : undefined;
}

export class StayAwakeManager {
    private readonly log = Logger.for('StayAwake');
    private readonly devices = new Map<string, DeviceState>();

    constructor(private readonly deps: StayAwakeDeps) {}

    /**
     * Keep the device at `udid` awake until the returned hold is released.
     * Returns at once; the work is queued, and a failure is logged and never
     * reaches the caller, because a stream is worth having without it.
     *
     * `sighted` settles once the tracker has read which device answers at
     * `udid`, or has taken too long; the device is then asked itself.
     */
    public acquire(udid: string, sighted: Promise<unknown> = Promise.resolve()): StayAwakeHold {
        let released = false;
        let device: DeviceState | undefined;
        const hold: StayAwakeHold = {
            release: () => {
                if (released) return;
                released = true;
                // Not among the holders when it never became one: released
                // before it was filed, or turning the setting on was refused.
                if (!device?.holders.delete(hold)) return;
                const held = device;
                this.enqueue(held, () => this.restoreIfUnheld(held, udid));
            },
        };
        const file = async () => {
            if (released) return;
            let serial: string;
            try {
                serial = knownSerial(udid) ?? (await this.askSerial(udid));
            } catch (err) {
                if (!released) this.warnNotTurnedOn(udid, err);
                return;
            }
            // Released while the device was asked: nothing may change any more.
            // From here to the end nothing is awaited, so sessions identified
            // at the same moment still find one state.
            if (released) return;
            const held = this.stateFor(serial);
            device = held;
            held.holders.add(hold);
            this.enqueue(held, () => this.turnOn(held, hold, udid));
        };
        sighted.then(file, file);
        return hold;
    }

    /**
     * Put back a value an earlier session left behind on the device at `udid`,
     * unless a live session is keeping it awake. Does nothing, and runs no adb
     * command, when nothing is saved for the device or its serial is not known
     * yet; the tracker calls again once it has read it.
     */
    public recover(udid: string): void {
        const serial = knownSerial(udid);
        if (!serial) return;
        const device = this.stateFor(serial);
        this.enqueue(device, () => this.restoreIfUnheld(device, udid));
    }

    /**
     * Wait until every queued step has run, or `timeoutMs` has passed. Returns
     * the devices whose steps had not finished, which a shutdown leaves for
     * `recover` at the next start.
     *
     * A device still being asked for its serial is not waited for. A shutdown
     * releases every session before it drains, and a released session changes
     * nothing when its answer comes (`acquire`).
     */
    public async drain(timeoutMs: number): Promise<string[]> {
        const busy = () => [...this.devices.values()].filter((device) => device.pending > 0);
        if (busy().length === 0) return [];
        let timer: NodeJS.Timeout | undefined;
        let timedOut = false;
        const timeout = new Promise<void>((resolve) => {
            timer = setTimeout(() => {
                timedOut = true;
                resolve();
            }, timeoutMs);
        });
        // Again until idle: a step can be queued while an earlier one runs.
        while (!timedOut && busy().length > 0) {
            await Promise.race([Promise.all(busy().map((device) => device.tail)), timeout]);
        }
        clearTimeout(timer);
        return busy().map((device) => device.key);
    }

    /** The serial from the device itself; throws when it gives none that names one device. */
    private async askSerial(udid: string): Promise<string> {
        const serial = (await this.deps.adb().shell(udid, 'getprop ro.serialno')).trim();
        if (!isUniqueSerial(serial)) {
            throw new Error(`the device has no serial of its own (it reports ${JSON.stringify(serial)})`);
        }
        return serial;
    }

    private stateFor(serial: string): DeviceState {
        const known = this.devices.get(serial);
        if (known) return known;
        const device: DeviceState = {
            key: serial,
            holders: new Set(),
            on: false,
            tail: Promise.resolve(),
            pending: 0,
        };
        this.devices.set(serial, device);
        return device;
    }

    private warnNotTurnedOn(device: string, err: unknown): void {
        this.log.warn(`${device}: stay awake not turned on for this session: ${(err as Error).message}`);
    }

    private enqueue(device: DeviceState, step: () => Promise<void>): void {
        device.pending++;
        device.tail = device.tail
            .then(step)
            .catch((err: unknown) => this.log.warn(`${device.key}: stay awake failed: ${(err as Error).message}`))
            .then(() => {
                device.pending--;
                if (device.pending === 0 && device.holders.size === 0) this.devices.delete(device.key);
            });
    }

    private savedOriginal(settings: Settings, key: string): string | undefined {
        const saved = settings.get(stayAwakeKey(key));
        return isOriginal(saved) ? saved : undefined;
    }

    private async turnOn(device: DeviceState, hold: StayAwakeHold, udid: string): Promise<void> {
        if (device.on || !device.holders.has(hold)) return;
        let original: string;
        try {
            const settings = this.deps.settings();
            if (!settings) throw new Error('there is no settings store to save the old value in');
            // A value already saved wins over a fresh read: it is from a
            // session whose restore never happened, and the device now answers
            // with our 7.
            const saved = this.savedOriginal(settings, device.key);
            original = saved ?? (await this.readOriginal(udid));
            // Everyone left while it was being read, so nothing is to be changed.
            if (device.holders.size === 0) return;
            if (saved === undefined) settings.set(stayAwakeKey(device.key), original);
        } catch (err) {
            // Without the old value there is no way back, so the setting is
            // left alone for this session.
            device.holders.delete(hold);
            this.warnNotTurnedOn(device.key, err);
            return;
        }
        // A write that fails here may still have reached the device, so the
        // session stays a holder and its release puts the original back.
        await this.deps.adb().shell(udid, `settings put global ${SETTING} ${ON_ANY_CHARGER}`);
        device.on = true;
        this.log.info(`${device.key}: stay awake turned on (${SETTING} was ${original})`);
    }

    private async readOriginal(udid: string): Promise<string> {
        const value = (await this.deps.adb().shell(udid, `settings get global ${SETTING}`)).trim();
        if (!isOriginal(value)) throw new Error(`the device reports ${SETTING} as ${JSON.stringify(value)}`);
        return value;
    }

    private async restoreIfUnheld(device: DeviceState, udid: string): Promise<void> {
        if (device.holders.size > 0) return;
        device.on = false;
        const settings = this.deps.settings();
        const original = settings && this.savedOriginal(settings, device.key);
        if (!settings || original === undefined) return;
        const command =
            original === UNSET ? `settings delete global ${SETTING}` : `settings put global ${SETTING} ${original}`;
        try {
            await this.deps.adb().shell(udid, command);
        } catch (err) {
            this.log.warn(
                `${device.key}: could not restore ${SETTING} to ${original}, will retry when the device is next ` +
                    `seen: ${(err as Error).message}`,
            );
            return;
        }
        settings.set(stayAwakeKey(device.key), null);
        this.log.info(`${device.key}: ${SETTING} restored to ${original}`);
    }
}

let adb: AdbClient | undefined;

/** The server's one manager. Config is read when a step runs, not at import. */
export const stayAwake = new StayAwakeManager({
    settings: () => Config.getInstance().db?.appSettings,
    adb: () => (adb ??= new AdbClient(Config.getInstance().adbPath)),
});
