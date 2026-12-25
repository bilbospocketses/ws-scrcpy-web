import { isUniqueSerial } from '../common/deviceSerial';
import { AdbClient } from './AdbClient';
import { serialReadOn } from './api/pendingLabels';
import { Config } from './Config';
import type { AppSettingsStore } from './db/AppSettingsStore';
import { Logger } from './Logger';
import { liveStreams } from './liveStreams';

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
 * or a device that drops off mid-stream, leaves a record: `recoverAny` puts the
 * value back, trying on every device poll while the device is connected
 * (ControlCenter calls it).
 *
 * WE ARE NOT ALONE. A second server, desktop scrcpy or the user can change the
 * same setting. So it is put back only while it still reads our 7, and a saved 7
 * is never written, only forgotten. Whoever saved the device's real value puts
 * it back, in whatever order the programs end.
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
    /**
     * The address the last restore failed at, until one succeeds or a session
     * turns the setting on again. While it is set, further failures are the
     * same streak and are not logged.
     */
    failedAt: string | undefined;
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
    /** A device is here while it is held, has steps to run, or failed to restore. */
    private readonly devices = new Map<string, DeviceState>();
    /** The last `recoverAny` could not read the store: said once, not on every poll. */
    private lookupFailed = false;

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
     * unless a live session is keeping it awake; see `recoverAny`.
     */
    public recover(udid: string): void {
        this.recoverAny([udid]);
    }

    /**
     * Put back what earlier sessions left behind on the devices at these
     * addresses. ControlCenter calls it on every device poll with every
     * connected address, so a restore that failed is tried again until it
     * succeeds. Never throws and waits for nothing.
     *
     * Almost always nothing is saved, and then a device costs one lookup in the
     * settings store. A device is also passed over while its serial is not
     * known, while a live session holds it, and while a step for it is queued
     * or running, so a slow adb never piles steps up.
     *
     * One attempt per device and call. A phone connected twice (USB and Wi-Fi)
     * is tried at the address after the one that failed last, so a dead
     * transport never keeps the other from its turn.
     *
     * Nothing starts while the streams are stopped, which is when adb is about
     * to be stopped or is being replaced: the value stays saved for the first
     * call after that, or for the next server.
     */
    public recoverAny(udids: Iterable<string>): void {
        if (liveStreams.isStopping()) return;
        const addressesOf = new Map<string, string[]>();
        for (const udid of udids) {
            const serial = knownSerial(udid);
            if (serial) addressesOf.set(serial, [...(addressesOf.get(serial) ?? []), udid]);
        }
        try {
            for (const [serial, addresses] of addressesOf) {
                const known = this.devices.get(serial);
                if (known && (known.pending > 0 || known.holders.size > 0)) continue;
                const settings = this.deps.settings();
                if (!settings || this.savedOriginal(settings, serial) === undefined) continue;
                const device = this.stateFor(serial);
                const last = device.failedAt === undefined ? -1 : addresses.indexOf(device.failedAt);
                const udid = addresses[(last + 1) % addresses.length]!;
                this.enqueue(device, () => this.restoreIfUnheld(device, udid));
            }
            this.lookupFailed = false;
        } catch (err) {
            if (!this.lookupFailed) {
                this.log.warn(`could not look up the saved stay-awake values: ${(err as Error).message}`);
            }
            this.lookupFailed = true;
        }
    }

    /**
     * Wait until every queued step has run, or `timeoutMs` has passed. Returns
     * the devices whose steps had not finished, whose values stay saved for
     * `recoverAny`, in this server or the next.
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
            failedAt: undefined,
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
                if (device.pending === 0 && device.holders.size === 0 && device.failedAt === undefined) {
                    this.devices.delete(device.key);
                }
            });
    }

    private savedOriginal(settings: Settings, key: string): string | undefined {
        const saved = settings.get(stayAwakeKey(key));
        return isOriginal(saved) ? saved : undefined;
    }

    private async turnOn(device: DeviceState, hold: StayAwakeHold, udid: string): Promise<void> {
        if (device.on || !device.holders.has(hold)) return;
        let original: string;
        let alreadyOn: boolean;
        try {
            const settings = this.deps.settings();
            if (!settings) throw new Error('there is no settings store to save the old value in');
            const now = await this.readOriginal(udid);
            // Everyone left while it was being read, so nothing is to be changed.
            if (device.holders.size === 0) return;
            alreadyOn = now === ON_ANY_CHARGER;
            // A value already saved is from a session whose restore never
            // happened. It wins only while the device answers with our 7;
            // anything else has been set since, and is the one to put back.
            const saved = this.savedOriginal(settings, device.key);
            original = alreadyOn && saved !== undefined ? saved : now;
            if (original !== saved) settings.set(stayAwakeKey(device.key), original);
        } catch (err) {
            // Without the old value there is no way back, so the setting is
            // left alone for this session.
            device.holders.delete(hold);
            this.warnNotTurnedOn(device.key, err);
            return;
        }
        // A write that fails here may still have reached the device, so the
        // session stays a holder and its release puts the original back.
        //
        // A 7 that is there already is not written again: it may be another
        // server's, which puts the device's own value back between our read and
        // our write, and a 7 written after that would stay for good.
        if (!alreadyOn) await this.deps.adb().shell(udid, `settings put global ${SETTING} ${ON_ANY_CHARGER}`);
        device.on = true;
        device.failedAt = undefined;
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
        // A saved 7 is never written: it is the device's own value, and is
        // there, or it was another server's, which puts back the real one.
        const nothingToWrite = original === ON_ANY_CHARGER;
        let now = original;
        try {
            if (!nothingToWrite) now = await this.putBack(udid, original);
            settings.set(stayAwakeKey(device.key), null);
        } catch (err) {
            if (device.failedAt === undefined) {
                this.log.warn(
                    `${device.key}: could not restore ${SETTING} to ${original}, will keep trying while the device ` +
                        `is connected: ${(err as Error).message}`,
                );
            }
            device.failedAt = udid;
            return;
        }
        device.failedAt = undefined;
        if (nothingToWrite) {
            this.log.info(`${device.key}: the saved ${SETTING} was ${original} itself, so nothing is written back`);
        } else if (now === original) {
            this.log.info(`${device.key}: ${SETTING} restored to ${original}`);
        } else {
            this.log.info(
                `${device.key}: ${SETTING} left at ${now}, which something else has set since (it was ${original})`,
            );
        }
    }

    /**
     * Write `original` back if the setting still reads our 7, and return what it
     * reads afterwards. Throws unless that is a value other than 7.
     *
     * One command, so that nothing comes between the look and the write: another
     * server, scrcpy or the user may have changed the setting meanwhile, and
     * then it is no longer ours to touch. What counts is the last line, the
     * setting read again. adb's own result says little: up to Android 6 it does
     * not carry the exit code, and a command that was cut can look like success.
     */
    private async putBack(udid: string, original: string): Promise<string> {
        const get = `settings get global ${SETTING}`;
        const write =
            original === UNSET ? `settings delete global ${SETTING}` : `settings put global ${SETTING} ${original}`;
        const output = await this.deps.adb().shell(udid, `[ "$(${get})" = ${ON_ANY_CHARGER} ] && ${write}; ${get}`);
        const now = output.trim().split('\n').at(-1)!.trim();
        if (!isOriginal(now)) throw new Error(`the device answered ${JSON.stringify(output)}`);
        if (now === ON_ANY_CHARGER) throw new Error(`the device still reports ${ON_ANY_CHARGER}`);
        return now;
    }
}

let adb: AdbClient | undefined;

/** The server's one manager. Config is read when a step runs, not at import. */
export const stayAwake = new StayAwakeManager({
    settings: () => Config.getInstance().db?.appSettings,
    adb: () => (adb ??= new AdbClient(Config.getInstance().adbPath)),
});
