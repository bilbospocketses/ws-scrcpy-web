import type { Db } from '../db/Db';

/**
 * A name typed at connect whose device serial was not yet known (row 19.5
 * follow-up).
 *
 * Right after `adb connect` a device can still be unauthorized, or slow, so
 * `getprop ro.serialno` fails or answers empty. The card reads names by that
 * serial, and an address-keyed copy would go stale on a rename, so the name is
 * held here against the transport adb opened, and filed under the serial the
 * first time it is known: when the device tracker reads the device's properties
 * (`Device.fetchDeviceInfo`), or on the next connect whose lookup succeeds. If
 * the tracker read them before the name could be held, it is filed at once.
 *
 * A device that turns out to have no serial that names it (`isUniqueSerial`) is
 * named under its transport instead (`filePendingUnderTransport`, issue 1003).
 * If its properties came back empty, its serial may only be late: the entry then
 * stays, and a serial read later takes the name.
 *
 * A serial from an mDNS scan hit is only what the device advertised: adbd
 * advertises `unidentified` or a random id for a device with none, and a hit can
 * be stale. The name is shown under it at once, so that it survives a connect
 * that fails and a restart, as it always did; but it is that serial's only once
 * the device confirms it. Every other way an entry ends gives that serial its
 * own name back: entries end in `leave` and nowhere else.
 *
 * Held in memory, never on disk. An entry lives until it is applied, the
 * transport disconnects, or `PENDING_LABEL_TTL_MS` passes, so it cannot later
 * name a different device that DHCP hands the same address. A restart drops it,
 * which costs only the name, as before the follow-up; a name shown under an
 * advertised serial then stays there, confirmed or not.
 */
export const PENDING_LABEL_TTL_MS = 10 * 60 * 1000;

interface TypedName {
    /** Empty for a connect with no name, which still has an address and MAC to record. */
    label: string;
    /** The serial the scan hit advertised, not confirmed by the device. */
    advertised?: string | undefined;
    /** The MAC resolved at connect time, off a container. */
    mac: string | null;
    /** The address a scan hit carries for this device (`scanAddressFor`). */
    scanAddress: string;
}

export interface PendingLabel extends TypedName {
    expiresAt: number;
    /** Already filed under the transport: from then on the store has the current name. */
    underTransport?: boolean;
    /** The connect failed: the name is the advertised device's or nobody's, not whoever answers there next. */
    failed?: boolean;
    /** Set when the entry ends: a device answered, a newer connect took its place, or nobody will answer. */
    left?: 'answered' | 'replaced' | 'dropped';
}

/** adb transport serial -> user id -> the name that user typed. */
const pending = new Map<string, Map<number, PendingLabel>>();

/**
 * User and advertised serial -> what is shown there without the device having
 * confirmed it: the user's own name for that serial, the typed one in its place,
 * and the entries it waits on. One record for all of them, since a hit can be
 * connected twice, or be advertised at two addresses, and what it had before is
 * what it had before the first.
 */
const shown = new Map<string, { before: string | undefined; label: string; waiting: Set<PendingLabel> }>();
const shownKey = (userId: number, serial: string): string => `${userId} ${serial}`;

/**
 * adb transport serial -> the device serial last read on it. The tracker polls
 * on its own clock and can read a device's properties while the connect route
 * is still awaiting getprop, the MAC and DNS; the route asks here before it
 * holds a name, so the name is filed whichever happens first.
 */
const serials = new Map<string, string>();

/**
 * The serial adb lists a TCP transport under: the connect address, with adb's
 * default port when none was given (`adb connect 10.0.0.5` lists
 * `10.0.0.5:5555`). A device tracker udid is already in this form.
 */
export function transportKey(address: string): string {
    return /:\d+$/.test(address) ? address : `${address}:5555`;
}

/**
 * File `label` under `key` for good (empty clears it): the user named that
 * device, so nothing still waiting may take the name back.
 */
export function fileName(db: Db, userId: number, key: string, label: string): void {
    shown.delete(shownKey(userId, key));
    if (label) db.devices.setLabel(userId, key, label);
    else db.devices.deleteLabel(userId, key);
}

/** Show the typed name under the serial the hit advertised, remembering the user's own. */
function showUnderAdvertised(db: Db, userId: number, e: PendingLabel): void {
    if (!e.advertised || !e.label) return;
    const key = shownKey(userId, e.advertised);
    const current = db.devices.getLabel(userId, e.advertised);
    let s = shown.get(key);
    // Changed since it was shown (a settings reset): what is there now is the user's.
    if (!s || current !== s.label) s = { before: current, label: e.label, waiting: new Set() };
    s.label = e.label;
    s.waiting.add(e);
    shown.set(key, s);
    db.devices.setLabel(userId, e.advertised, e.label);
}

/**
 * The device answered with `serial`, or nobody will (undefined). Its own serial
 * confirms the name shown under the advertised one. Anything else takes it back,
 * unless the user changed it since, or another entry still waits on that serial,
 * whose name then shows.
 */
function settleAdvertised(db: Db, userId: number, e: PendingLabel, serial?: string): void {
    const { advertised } = e;
    if (!advertised) return;
    const key = shownKey(userId, advertised);
    const s = shown.get(key);
    if (!s?.waiting.delete(e)) return;
    const confirmed = serial === advertised;
    const last = [...s.waiting].at(-1);
    if (confirmed || !last) shown.delete(key);
    if (db.devices.getLabel(userId, advertised) !== s.label) return;
    const name = confirmed ? e.label : last ? last.label : s.before;
    s.label = name ?? '';
    if (name === undefined) db.devices.deleteLabel(userId, advertised);
    else db.devices.setLabel(userId, advertised, name);
}

/** The one way an entry ends, so that no ending can forget the name shown under an advertised serial. */
function leave(
    db: Db,
    key: string,
    userId: number,
    e: PendingLabel,
    how: NonNullable<PendingLabel['left']>,
    serial?: string,
): void {
    const byUser = pending.get(key);
    byUser?.delete(userId);
    if (byUser?.size === 0) pending.delete(key);
    e.left = how;
    settleAdvertised(db, userId, e, serial);
}

/**
 * Hold a name typed at connect until the device at `address` answers, and show it
 * under the advertised serial meanwhile. Returns the entry that waits now.
 */
export function holdName(
    db: Db,
    address: string,
    userId: number,
    typed: TypedName,
    now: number = Date.now(),
): PendingLabel {
    for (const [key, byUser] of [...pending]) {
        for (const [user, e] of [...byUser]) if (e.expiresAt <= now) leave(db, key, user, e, 'dropped');
    }
    const key = transportKey(address);
    const held = pending.get(key)?.get(userId);
    // A connect with no name does not drop one still waiting.
    if (held && !typed.label) return held;
    if (held) leave(db, key, userId, held, 'replaced');
    const entry: PendingLabel = { ...typed, expiresAt: now + PENDING_LABEL_TTL_MS };
    const byUser = pending.get(key) ?? new Map<number, PendingLabel>();
    byUser.set(userId, entry);
    pending.set(key, byUser);
    showUnderAdvertised(db, userId, entry);
    return entry;
}

/**
 * File any name waiting on `address` under `serial`, which the device itself
 * reported, and record the address (and MAC) a rescan will reach the device by.
 * This is the first real answer since the name was typed, so the name is this
 * device's and replaces a saved one. The entry is then done with: a device that
 * answers there later does not get it. An expired entry names nobody but the
 * device it advertised. A name already filed under the transport moves to the
 * serial as it is now, and one already shown under the advertised serial stays as
 * it is now, a rename or clear included.
 */
export function applyPendingLabels(db: Db, address: string, serial: string, now: number = Date.now()): void {
    const key = transportKey(address);
    serials.set(key, serial);
    for (const [userId, e] of [...(pending.get(key) ?? [])]) {
        leave(db, key, userId, e, 'answered', serial);
        if (e.advertised !== serial) {
            if (e.failed || e.expiresAt <= now) continue;
            const label = e.underTransport ? db.devices.getLabel(userId, key) : e.label;
            if (e.underTransport) db.devices.deleteLabel(userId, key);
            if (label) fileName(db, userId, serial, label);
        }
        db.devices.claimAddress(serial, e.scanAddress, now);
        if (e.mac) {
            db.devices.recordMac(serial, e.mac);
            // Connect copied the typed name there; the copy follows the serial's.
            const name = db.devices.getLabel(userId, serial);
            if (name) db.devices.setLabel(userId, e.mac, name);
            else dropMacCopy(db, userId, e);
        }
    }
}

/** Remove the copy of the typed name that connect put under the MAC, if it is still that one. */
function dropMacCopy(db: Db, userId: number, e: PendingLabel): void {
    if (e.mac && e.label && db.devices.getLabel(userId, e.mac) === e.label) db.devices.deleteLabel(userId, e.mac);
}

/**
 * File any name waiting on `address` under the transport itself: the tracker
 * read the device there and it has no serial that names it (issue 1003), so a
 * serial noted for the address no longer holds. The copy connect put under the
 * MAC goes, since containers behind one host share that MAC and a rename made by
 * transport would not reach it.
 *
 * `settled` says the device really answered, so the name is this device's: the
 * entry is done with, and another device that takes the address over does not get
 * the name. After an empty answer the entry stays, in case the serial is only
 * late.
 */
export function filePendingUnderTransport(db: Db, address: string, settled: boolean, now: number = Date.now()): void {
    const key = transportKey(address);
    serials.delete(key);
    for (const [userId, e] of [...(pending.get(key) ?? [])]) {
        if (settled || e.failed) {
            leave(db, key, userId, e, 'answered');
        } else {
            settleAdvertised(db, userId, e);
            e.advertised = undefined;
        }
        if (e.failed || e.underTransport || e.expiresAt <= now) continue;
        if (e.label) {
            fileName(db, userId, key, e.label);
            dropMacCopy(db, userId, e);
        }
        e.underTransport = true;
    }
}

/**
 * The device serial already read on the transport at `address`, if it is still
 * up. Also how `SettingsApi` keys a transport's stream settings by serial (M11).
 */
export function serialReadOn(address: string): string | undefined {
    return serials.get(transportKey(address));
}

/**
 * The transport at `address` stopped answering as a device (offline,
 * unauthorized, gone): whoever answers there next may be another device, so
 * the serial read on it no longer holds (M11 fix 1, m5). A name still waiting
 * on it is kept, since a device that was unauthorized at connect is the case it
 * waits for.
 */
export function forgetSerialReadOn(address: string): void {
    serials.delete(transportKey(address));
}

/** The transport at `address` went away: whatever answers there next is not the device that was named. */
export function forgetPendingLabels(db: Db, address: string): void {
    const key = transportKey(address);
    serials.delete(key);
    for (const [userId, e] of [...(pending.get(key) ?? [])]) leave(db, key, userId, e, 'dropped');
}

export function _resetPendingLabelsForTest(): void {
    pending.clear();
    shown.clear();
    serials.clear();
}
