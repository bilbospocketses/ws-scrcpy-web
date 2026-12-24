import { ControlCenter } from '../goog-device/services/ControlCenter';
import { serialReadOn } from './pendingLabels';

/**
 * How long a request keyed by a live transport waits for the tracker to read
 * which device answers there (M11 fix 1). The read is one `getprop` and
 * normally lands within a second of the transport appearing.
 */
export const SERIAL_WAIT_MS = 3000;

/** Seconds a client is told to wait before asking again when the read has not landed. */
export const SERIAL_RETRY_AFTER_S = 1;

/**
 * The key a device's stream settings (M11) and its name (issue 1003) are filed
 * under: the serial the tracker read on transport `requested`, or `requested`
 * itself when it is not a transport the tracker holds (the device list asks by
 * serial; an e2e fake device has no transport) or the device there reported no
 * serial that names one device. Null while a live transport's serial is still
 * being read: filed under the transport, a setting written then would never
 * reach the serial, since a set already under the serial is never replaced by a
 * transport's, and a name would leave the card once the serial was read.
 */
export async function deviceKeyFor(requested: string, waitMs: number): Promise<string | null> {
    const known = serialReadOn(requested);
    if (known) return known;
    const live = ControlCenter.hasInstance() ? ControlCenter.getInstance().getDevice(requested) : undefined;
    if (!live) return requested;
    if (!(await live.whenSighted(waitMs))) return null;
    return serialReadOn(requested) ?? requested;
}
