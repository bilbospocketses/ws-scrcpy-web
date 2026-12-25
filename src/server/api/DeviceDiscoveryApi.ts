import type { IncomingMessage, ServerResponse } from 'http';
import { isUniqueSerial } from '../../common/deviceSerial';
import { AdbClient, AdbExecError, parseSerialFromMdnsName } from '../AdbClient';
import { adbErrorLines, adbFailureReason } from '../adbFailure';
import { resolveUserId } from '../auth/currentUser';
import { Config } from '../Config';
import { parseScreenState, SCREEN_STATE_COMMAND } from '../deviceScreenState';
import type { Device } from '../goog-device/Device';
import { deleteCommand, deleteFailure, NO_ANSWER } from '../goog-device/deleteOnDevice';
import { ControlCenter } from '../goog-device/services/ControlCenter';
import { Logger } from '../Logger';
import { lookupIpv4 } from '../network/lookupIpv4';
import { resolveMac } from '../network/MacResolver';
import { detectSubnet } from '../network/SubnetDetector';
import {
    hostOf,
    isProbeAddressSerial,
    isTransportRow,
    resolveHitIdentity,
    scanAddressFor,
} from '../network/scanIdentity';
import { assertDeletablePaths, isConnectAddress, serialInLog } from '../security/deviceInput';
import { describeError } from '../services/connectionGuard';
import { inContainer } from './containerGuard';
import { deviceKeyFor, SERIAL_RETRY_AFTER_S, SERIAL_WAIT_MS } from './deviceKeyFor';
import { upsertObservedDevices } from './deviceObserved';
import {
    applyPendingLabels,
    confirmFailed,
    confirmName,
    fileName,
    forgetPendingLabels,
    holdName,
    nextOrder,
    noteAddress,
    recordMacOf,
    serialReadOn,
    transportKey,
    tryName,
    withdrawName,
} from './pendingLabels';
import { BodyTooLargeError, InvalidJsonError, readJsonBodyStrict, sendInternalError } from './utils';

const log = Logger.for('DeviceDiscoveryApi');

/**
 * Whether a delete was cut off once it had begun. The command itself always exits
 * with 0; another end and not a word is how adb goes when the device goes away under
 * it, or when it is killed. Before the command begins adb gives a reason, and what
 * comes from starting its server is about no `shell`. A stop of adb (`stopped`) kills
 * the delete that runs and refuses the next one, which has not begun.
 */
function isCutOff(err: unknown): boolean {
    if (!(err instanceof AdbExecError) || !err.args.includes('shell')) return false;
    if (err.kind === 'stopped') return (err.cause as { killed?: boolean } | undefined)?.killed === true;
    return (err.kind === 'exit' || err.kind === 'unknown') && adbErrorLines(err).length === 0;
}

export type DisconnectOutcome = { status: number; success: boolean; message: string };

/**
 * adb prints `disconnected <addr>` when it tore a connection down, and
 * `error: no such device '<addr>'` when the address was not connected in the
 * first place. Only the first used to count as success, so a disconnect whose
 * outcome was already true answered 500 — a caller could not tell a real
 * failure from a cleanup or arrange step running against an already-clean
 * state. Treat "not connected" as the no-op it is and answer 200, mirroring
 * how connect already treats "already connected" as success.
 */
export function classifyDisconnectResult(result: string): DisconnectOutcome {
    const message = result.trim();
    if (message.includes('disconnected')) return { status: 200, success: true, message };
    if (/no such device/i.test(message)) return { status: 200, success: true, message: 'not connected' };
    return { status: 500, success: false, message };
}

/** The device the tracker holds on adb transport `udid`, if any. */
function trackedDevice(udid: string): Device | undefined {
    return ControlCenter.hasInstance() ? ControlCenter.getInstance().getDevice(udid) : undefined;
}

export class DeviceDiscoveryApi {
    private adbClient: AdbClient;

    constructor(private readonly serialWaitMs: number = SERIAL_WAIT_MS) {
        this.adbClient = new AdbClient(Config.getInstance().adbPath);
    }

    async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
        const url = req.url || '';
        if (!url.startsWith('/api/devices')) return false;

        res.setHeader('Content-Type', 'application/json');

        try {
            if (req.method === 'POST' && url === '/api/devices/scan') {
                const discovered = await this.adbClient.mdnsServices();
                const connectable = discovered.filter(
                    (d) => d.service.includes('_adb') && !d.service.includes('pairing'),
                );
                const connected = await this.adbClient.devices();
                const connectedAddresses = new Set(connected.map((d) => d.serial));
                const db = Config.getInstance().db;
                const userId = resolveUserId(req);
                const available = connectable
                    .filter((d) => {
                        const addr = `${d.address}:${d.port}`;
                        return !connectedAddresses.has(addr);
                    })
                    .map((d) => {
                        const serial = parseSerialFromMdnsName(d.name, d.service);
                        // The name and remembered model, resolved as `/ws-scan`
                        // does for an mDNS hit (read before the sighting upsert
                        // below). A model on record for the serial comes first.
                        const { label, model } = resolveHitIdentity({
                            address: `${d.address}:${d.port}`,
                            hitSerial: serial,
                            mac: null,
                            labelFor: (key) => db.devices.getLabel(userId, key),
                            deviceByAddress: (address) => db.devices.findByAddress(address),
                        });
                        const onRecord = isUniqueSerial(serial) ? db.devices.getDevice(serial) : undefined;
                        return { ...d, serial, label, model: onRecord?.model ?? model };
                    });
                // Record where a device on record answers. Any other serial is
                // only advertised: a device with none makes one up, and only a
                // connect tells the two apart (issue 1003). Nor does an
                // advertisement take the address from a device named by it.
                upsertObservedDevices(
                    db,
                    available
                        .map((d) => ({
                            serial: d.serial,
                            address: `${d.address}:${d.port}`,
                            lastSeenAt: Date.now(),
                        }))
                        .filter(
                            (d) =>
                                isUniqueSerial(d.serial) &&
                                db.devices.getDevice(d.serial) !== undefined &&
                                !isTransportRow(db.devices.findByAddress(d.address)?.serial),
                        ),
                );
                res.writeHead(200);
                res.end(JSON.stringify(available));
                return true;
            }

            if (req.method === 'GET' && url === '/api/devices/scan/subnet') {
                // In a container the only interface is docker's (172.17.0.0/16 on
                // the default bridge: 65,534 hosts and never the user's phones), and
                // the image has no `ip` to ask for a gateway. Say so instead of
                // proposing it; the scan dialog then asks for the LAN subnet
                // (item 11, row 20.20).
                if (inContainer()) {
                    res.writeHead(200);
                    res.end(JSON.stringify({ container: true }));
                    return true;
                }
                const detected = await detectSubnet();
                res.writeHead(200);
                res.end(JSON.stringify(detected));
                return true;
            }

            if (req.method === 'POST' && url === '/api/devices/connect') {
                const { address, serial, label } = await readJsonBodyStrict<{
                    address?: string;
                    serial?: string;
                    label?: string;
                }>(req);
                if (!address) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'address is required' }));
                    return true;
                }
                // `address` reaches adb as an argv element of `adb connect`, and
                // below as the device selector for `adb shell <address>`. Until
                // this check existed the presence test above was the only gate,
                // so a leading '-' went straight through — `-H` points adb at
                // another server entirely. The message deliberately does not
                // echo the input: it is attacker-controlled and would land in
                // the caller's DOM.
                //
                // THE ADMIN GATE, decided rather than overlooked (2026-09-18):
                // this route stays UNGATED while the neighbouring
                // `/api/devices/pair/*` routes sit behind `requireAdmin`. The
                // asymmetry IS the decision. Pairing establishes a PERSISTENT
                // trust relationship with a NEW device on behalf of the whole
                // server; connect only attaches to a device the server already
                // trusts, which is ordinary day-to-day use. See the matching
                // note in `PairingApi.handle` — one story, told from both sides.
                if (!isConnectAddress(address)) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'address must be a host or host:port' }));
                    return true;
                }
                const db = Config.getInstance().db;
                const userId = resolveUserId(req);
                // A subnet-scan (TCP-probe) hit posts its probe address as
                // `serial`. That is not the device's identity: the card reads
                // labels by `ro.serialno`, so it is looked up below instead
                // (row 19.5). An mDNS hit's is what the device advertised, and
                // one many devices share is no serial here (issue 1003).
                const advertised =
                    serial && isUniqueSerial(serial) && !isProbeAddressSerial(serial, address) ? serial : undefined;
                // mDNS path: the label shows under the advertised serial from
                // before the connect, also if that fails, and is held until the
                // device confirms the serial. `pendingLabels` takes it back if
                // it does not.
                const typed = nextOrder();
                // A name the store refuses does not stop the connect: it is
                // logged, and the answer says so (`nameSaved`). That goes for an
                // empty one too, which withdraws; only a connect that sent no
                // name at all has nothing to say.
                let nameRefused = false;
                const saving = <T>(save: () => T): T | undefined => {
                    try {
                        return save();
                    } catch (err) {
                        if (typeof label === 'string' && !nameRefused) {
                            nameRefused = true;
                            log.error(`connect ${address}: the name was not saved: ${(err as Error)?.message ?? err}`);
                        }
                        return undefined;
                    }
                };
                const hold = () =>
                    saving(() =>
                        holdName(db, address, userId, {
                            label: nameRefused ? '' : (label ?? ''),
                            typed,
                            mac: null,
                            scanAddress: transportKey(address),
                            advertised,
                        }),
                    );
                // Sent empty, not left out: the user withdrew the name an
                // earlier try for this address sent.
                if (label === '') saving(() => withdrawName(db, address, userId));
                let held = advertised && label ? hold() : undefined;
                let result = '';
                let success = false;
                try {
                    result = await this.adbClient.connect(address);
                    success = result.includes('connected');
                } finally {
                    // Any other name, and the address of a hit connected with
                    // none, is held from here on, so that a disconnect during
                    // the lookups below ends its wait too.
                    if (success && (label || advertised)) held ??= hold();
                    if (held) {
                        held.returned = nextOrder();
                        if (!success) {
                            held.failed = true;
                            if (advertised) saving(() => confirmFailed(db, advertised));
                        }
                    }
                }
                log.info(`connect ${address} → ${success ? 'OK' : 'FAIL'}: ${result.trim().replace(/\s+/g, ' ')}`);
                if (success) {
                    // Persist the label under the device's real serial AND its MAC.
                    // Storing under both keys lets future scans (which may only have
                    // MAC from ARP — no serial without racing adb) still rehydrate
                    // the label.
                    //
                    // Every connect, named or not, also records the address the
                    // device answered at against its real serial. A rescan hit
                    // carries only that address (and, off a container, a MAC), so
                    // this is the join that lets it read the serial's CURRENT
                    // label, including a rename made later on the card (rows
                    // 19.4 and 19.5).
                    //
                    // The MAC is recorded against the serial too, so a rename or
                    // clear on the card can keep the MAC copy in step.
                    //
                    // A device still unauthorized, or slow, fails or answers
                    // empty to the serial lookup. A typed name is then held
                    // against the transport (`pendingLabels`) and filed under the
                    // serial once the device tracker or a later connect learns
                    // it, rather than under the address, which would go stale.
                    // Once the tracker has read the device and it has no serial
                    // that names it, the transport is its key (issue 1003).
                    //
                    // An advertised serial is no answer from the device (adbd
                    // makes one up when there is none), so it is neither noted
                    // as read nor given the address; the tracker's read decides.
                    try {
                        let realSerial: string | undefined;
                        let own = false;
                        if (!advertised) {
                            const lookedUp = (
                                await this.adbClient.shell(address, 'getprop ro.serialno').catch(() => '')
                            ).trim();
                            if (isUniqueSerial(lookedUp)) realSerial = lookedUp;
                            own = realSerial !== undefined;
                        }
                        const ip = hostOf(address);
                        // No MAC in a container: `ip neigh` is not in the image, and
                        // through docker's NAT it could not see a LAN device anyway.
                        const mac = (label || realSerial || advertised) && !inContainer() ? await resolveMac(ip) : null;
                        const scanAddress = await scanAddressFor(address, lookupIpv4);
                        // The device tracker may have read the serial while the
                        // lookups above were awaited.
                        realSerial ??= serialReadOn(address);
                        // A disconnect drops that note, and a tracker that did
                        // not poll before this connect sees no change and does
                        // not read the device again. Its last read still holds
                        // when the hit advertises the same serial.
                        const read = trackedDevice(transportKey(address))?.descriptor;
                        if (advertised && read?.['properties.read'] && read['ro.serialno'] === advertised) {
                            realSerial ??= advertised;
                        }
                        // An entry that ended during the lookups does not come
                        // back: its name was filed, a newer connect has its own,
                        // or the connection is gone again.
                        const serialRead = realSerial;
                        saving(() => {
                            if (held && !held.left) noteAddress(db, userId, held, mac, scanAddress);
                            if (serialRead) {
                                applyPendingLabels(db, address, serialRead);
                                // This device gave its serial to this connect, so the
                                // name is its own even if the connection is gone again.
                                if (label && own) confirmName(db, userId, serialRead, label, typed);
                            }
                            // The tracker may have read it before the name was held.
                            const tracked = serialRead ? undefined : trackedDevice(transportKey(address));
                            if (tracked?.isKeyedByTransport()) tracked.keyByTransport();
                            if (label && held && !held.left) tryName(db, userId, label);
                        });
                        if (serialRead) {
                            db.devices.claimAddress(serialRead, scanAddress, Date.now());
                            if (mac) recordMacOf(db, userId, serialRead, mac, label ? typed : undefined);
                        }
                    } catch (err) {
                        // Partial persist is OK: the address and MAC are found
                        // again on a later connect.
                        log.warn(`connect ${address}: address or MAC not recorded: ${(err as Error)?.message ?? err}`);
                    }
                }
                res.writeHead(success ? 200 : 500);
                res.end(
                    JSON.stringify({
                        success,
                        message: result.trim(),
                        ...(success && nameRefused ? { nameSaved: false } : {}),
                    }),
                );
                return true;
            }

            if (req.method === 'POST' && url === '/api/devices/disconnect') {
                const { address } = await readJsonBodyStrict<{ address?: string }>(req);
                if (!address) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'address is required' }));
                    return true;
                }
                // Same hazard as `/connect` above, same shape: this value is an
                // argv element of `adb disconnect`. Validated here too rather
                // than left as the one unguarded neighbour of the route that
                // prompted the check.
                if (!isConnectAddress(address)) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'address must be a host or host:port' }));
                    return true;
                }
                const result = await this.adbClient.disconnect(address);
                const outcome = classifyDisconnectResult(result);
                if (outcome.success) forgetPendingLabels(Config.getInstance().db, address);
                res.writeHead(outcome.status);
                res.end(JSON.stringify({ success: outcome.success, message: outcome.message }));
                return true;
            }

            if (req.method === 'GET' && url.startsWith('/api/devices/screen-state')) {
                const parsedUrl = new URL(url, `http://${req.headers.host}`);
                const udid = parsedUrl.searchParams.get('udid');
                if (!udid) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'udid is required' }));
                    return true;
                }
                // Also reports `locked`: while the keyguard is up Android hands
                // scrcpy a black surface, so a locked phone is otherwise
                // indistinguishable from a broken stream (see issue #498).
                const output = await this.adbClient.shell(udid, SCREEN_STATE_COMMAND);
                res.writeHead(200);
                res.end(JSON.stringify(parseScreenState(output)));
                return true;
            }

            if (req.method === 'POST' && url === '/api/devices/sleep-wake') {
                const { udid, action } = await readJsonBodyStrict<{ udid?: string; action?: string }>(req);
                if (!udid || !action) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'udid and action are required' }));
                    return true;
                }
                const keyevent = action === 'sleep' ? 223 : 224;
                await this.adbClient.shell(udid, `input keyevent ${keyevent}`);
                // Re-check state after a brief delay for the device to respond
                await new Promise((r) => setTimeout(r, 500));
                const output = await this.adbClient.shell(udid, 'dumpsys power 2>/dev/null | grep mWakefulness');
                const awake = output.includes('Awake');
                res.writeHead(200);
                res.end(JSON.stringify({ awake }));
                return true;
            }

            if (req.method === 'GET' && url === '/api/devices/labels') {
                const labels = Config.getInstance().db.devices.getAllLabels(resolveUserId(req));
                res.writeHead(200);
                res.end(JSON.stringify(labels));
                return true;
            }

            if (req.method === 'PUT' && url === '/api/devices/labels') {
                const { serial, label } = await readJsonBodyStrict<{ serial?: string; label?: string }>(req);
                if (!serial) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'serial is required' }));
                    return true;
                }
                // The card sends the serial, or the adb transport when the device
                // has no serial that names it or none was read yet. The last is
                // settled first, as for stream settings: filed under the
                // transport, the name would leave the card with the read. A
                // serial the app has on record needs no read: a USB phone's is
                // also its transport, and it can be renamed while offline.
                const db = Config.getInstance().db;
                const onRecord =
                    isUniqueSerial(serial) &&
                    !isProbeAddressSerial(serial, '') &&
                    db.devices.getDevice(serial) !== undefined;
                const deviceId = onRecord ? serial : await deviceKeyFor(serial, this.serialWaitMs);
                if (deviceId === null) {
                    res.setHeader('Retry-After', String(SERIAL_RETRY_AFTER_S));
                    res.writeHead(503);
                    res.end(JSON.stringify({ error: 'the device has not been read yet' }));
                    return true;
                }
                // A placeholder is a key only where it is the adb transport
                // itself, as for a USB device that reports one.
                const tracked = trackedDevice(deviceId);
                if (!tracked && !isUniqueSerial(deviceId)) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'serial does not name one device' }));
                    return true;
                }
                const userId = resolveUserId(req);
                // The copy a connect filed under the device's MAC follows the
                // serial: left alone, a rescan that reaches the device by MAC
                // would bring a cleared or old name back (row 19.5 follow-up).
                const mac = db.devices.getMac(deviceId);
                for (const key of mac ? [deviceId, mac] : [deviceId]) fileName(db, userId, key, label ?? '');
                if (tracked?.isKeyedByTransport()) tracked.claimOwnTransport();
                res.writeHead(200);
                res.end(JSON.stringify({ success: true }));
                return true;
            }

            if (req.method === 'POST' && url === '/api/devices/files/delete') {
                const { udid, paths } = await readJsonBodyStrict<{ udid?: string; paths?: unknown }>(req);
                if (!udid) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'udid is required' }));
                    return true;
                }
                let safePaths: string[];
                try {
                    // Bound + validate the targets before any privileged delete:
                    // refuses unbounded lists, traversal, and catastrophic roots
                    // (/sdcard, /data, …). udid is serial-checked by adbClient.
                    safePaths = assertDeletablePaths(paths);
                } catch (e) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: (e as Error).message }));
                    return true;
                }
                // `unsure`: how it ended is not known, and it may even go on.
                const errors: { path: string; error: string; unsure?: true }[] = [];
                for (const filePath of safePaths) {
                    try {
                        // No time limit, as for a push: a folder with many files takes the
                        // device minutes, and one given up on here may go on over there.
                        const answer = await this.adbClient.shell(udid, deleteCommand(filePath), 0);
                        const failure = deleteFailure(filePath, answer);
                        if (failure === undefined) continue;
                        // Neither the path nor the answer, which quotes it.
                        log.error(`delete failed (${serialInLog(udid)}): the device did not delete it`);
                        errors.push({
                            path: filePath,
                            error: failure,
                            ...(failure === NO_ANSWER && { unsure: true }),
                        });
                    } catch (err) {
                        log.error(`delete failed (${serialInLog(udid)}): ${describeError(err)}`);
                        errors.push({
                            path: filePath,
                            ...(isCutOff(err) ? { error: NO_ANSWER, unsure: true } : { error: adbFailureReason(err) }),
                        });
                    }
                }
                const success = errors.length === 0;
                res.writeHead(success ? 200 : 207);
                res.end(JSON.stringify({ success, errors: errors.length > 0 ? errors : undefined }));
                return true;
            }

            res.writeHead(404);
            res.end(JSON.stringify({ error: 'Not found' }));
            return true;
        } catch (err: any) {
            if (err instanceof BodyTooLargeError) {
                res.writeHead(413);
                res.end(JSON.stringify({ error: 'request body too large' }));
                return true;
            }
            if (err instanceof InvalidJsonError) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: 'invalid JSON body' }));
                return true;
            }
            log.error(`${req.method} ${req.url} threw: ${err?.message ?? String(err)}`);
            sendInternalError(res);
            return true;
        }
    }
}
