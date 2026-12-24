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
    /** When it was typed (`nextTyped`): a later name outranks an earlier one for the same device. */
    typed: number;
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

/** What is shown under an advertised serial without the device having confirmed it. */
interface ShownName {
    /** The user's own name for that serial: from before the first entry, or confirmed since. */
    before: string | undefined;
    /** The name in its place: the one typed last of those waiting. */
    label: string;
    waiting: Set<PendingLabel>;
}

/**
 * User and advertised serial -> the name shown there. One record for all entries
 * that wait on it, since a hit can be connected twice, or be advertised at two
 * addresses.
 */
const shown = new Map<string, ShownName>();
const shownKey = (userId: number, serial: string): string => `${userId} ${serial}`;

let typedCount = 0;
/** The order names are typed in: taken when a connect request arrives. */
export function nextTyped(): number {
    return ++typedCount;
}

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

/** User and key -> when the name filed there was typed, so an older one that waited longer does not replace it. */
const filed = new Map<string, number>();

/**
 * File `label` under `key` for good (empty clears it): the user named that
 * device, so nothing still waiting may take the name back.
 */
export function fileName(db: Db, userId: number, key: string, label: string, typed: number = nextTyped()): void {
    shown.delete(shownKey(userId, key));
    filed.set(shownKey(userId, key), typed);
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
    s.waiting.add(e);
    shown.set(key, s);
    showLast(db, userId, e.advertised, s);
}

/** Show the name typed last of those still waiting, or the user's own when none is. */
function showLast(db: Db, userId: number, serial: string, s: ShownName): void {
    let last: PendingLabel | undefined;
    for (const e of s.waiting) if (!last || e.typed > last.typed) last = e;
    if (!last) shown.delete(shownKey(userId, serial));
    const name = last ? last.label : s.before;
    s.label = name ?? '';
    if (name === undefined) db.devices.deleteLabel(userId, serial);
    else db.devices.setLabel(userId, serial, name);
}

/**
 * The device itself reported `serial`, so `label`, typed for its address, is its
 * name, unless the user has named it since. That settles the names typed for it
 * earlier. One typed later still waits for its own address: it keeps showing, and
 * gives way to this one if that turns out to be another device.
 */
export function confirmName(db: Db, userId: number, serial: string, label: string, typed: number): void {
    const key = shownKey(userId, serial);
    if ((filed.get(key) ?? 0) > typed) return;
    const s = shown.get(key);
    const later = [...(s?.waiting ?? [])].filter((e) => e.typed > typed);
    if (!s || !later.length || db.devices.getLabel(userId, serial) !== s.label) {
        fileName(db, userId, serial, label, typed);
        return;
    }
    filed.set(key, typed);
    s.before = label;
    s.waiting = new Set(later);
    showLast(db, userId, serial, s);
}

/** The user's own name for `serial`, not one that is only shown there. */
export function ownName(db: Db, userId: number, serial: string): string | undefined {
    const current = db.devices.getLabel(userId, serial);
    const s = shown.get(shownKey(userId, serial));
    return s && current === s.label ? s.before : current;
}

/**
 * The device answered with `serial`, or nobody will (undefined). Its own serial
 * confirms the name shown under the advertised one, and anything else takes it
 * back, unless the user changed it since.
 */
function settleAdvertised(db: Db, userId: number, e: PendingLabel, serial?: string): void {
    const { advertised } = e;
    if (!advertised) return;
    const key = shownKey(userId, advertised);
    const s = shown.get(key);
    if (!s?.waiting.has(e)) return;
    if (db.devices.getLabel(userId, advertised) !== s.label) {
        shown.delete(key);
    } else if (serial === advertised) {
        confirmName(db, userId, advertised, e.label, e.typed);
    } else {
        s.waiting.delete(e);
        showLast(db, userId, advertised, s);
    }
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
 * device's and replaces one saved before it. The entry is then done with: a device that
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
            // A rename on the card since is newer than the name typed at connect.
            const typed = (e.underTransport && filed.get(shownKey(userId, key))) || e.typed;
            if (e.underTransport) db.devices.deleteLabel(userId, key);
            if (label) confirmName(db, userId, serial, label, typed);
        }
        db.devices.claimAddress(serial, e.scanAddress, now);
        if (e.mac) {
            db.devices.recordMac(serial, e.mac);
            // Connect copied the typed name there; the copy follows the serial's.
            const name = ownName(db, userId, serial);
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
            fileName(db, userId, key, e.label, e.typed);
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
    filed.clear();
    serials.clear();
}
