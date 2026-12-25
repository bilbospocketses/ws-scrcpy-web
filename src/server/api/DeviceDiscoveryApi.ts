import type { IncomingMessage, ServerResponse } from 'http';
import { AdbClient, AdbExecError, parseSerialFromMdnsName } from '../AdbClient';
import { adbErrorLines, adbFailureReason } from '../adbFailure';
import { resolveUserId } from '../auth/currentUser';
import { Config } from '../Config';
import { parseScreenState, SCREEN_STATE_COMMAND } from '../deviceScreenState';
import { deleteCommand, deleteFailure, NO_ANSWER } from '../goog-device/deleteOnDevice';
import { Logger } from '../Logger';
import { lookupIpv4 } from '../network/lookupIpv4';
import { resolveMac } from '../network/MacResolver';
import { detectSubnet } from '../network/SubnetDetector';
import { hostOf, isProbeAddressSerial, scanAddressFor } from '../network/scanIdentity';
import { assertDeletablePaths, isConnectAddress } from '../security/deviceInput';
import { inContainer } from './containerGuard';
import { upsertObservedDevices } from './deviceObserved';
import { applyPendingLabels, forgetPendingLabels, rememberPendingLabel, serialReadOn } from './pendingLabels';
import { BodyTooLargeError, InvalidJsonError, readJsonBodyStrict, sendInternalError } from './utils';

const log = Logger.for('DeviceDiscoveryApi');

/**
 * Whether a delete was cut off once it had begun. The command itself always exits
 * with 0; another end and not a word is how adb goes when the device goes away under
 * it, or when it is killed. Before the command begins adb gives a reason, and what
 * comes from starting its server is about no `shell`.
 */
function isCutOff(err: unknown): boolean {
    return (
        err instanceof AdbExecError &&
        (err.kind === 'exit' || err.kind === 'unknown') &&
        err.args.includes('shell') &&
        adbErrorLines(err).length === 0
    );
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

export class DeviceDiscoveryApi {
    private adbClient: AdbClient;

    constructor() {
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
                        // Enrich with the remembered model from a prior observation
                        // (read before the sighting upsert below).
                        const observed = db.devices.getDevice(serial);
                        return {
                            ...d,
                            serial,
                            label: db.devices.getLabel(userId, serial) || '',
                            model: observed?.model ?? null,
                        };
                    });
                // Record this sighting in the shared observed table.
                upsertObservedDevices(
                    db,
                    available.map((d) => ({
                        serial: d.serial,
                        address: `${d.address}:${d.port}`,
                        lastSeenAt: Date.now(),
                    })),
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
                // (row 19.5). Only a real serial (an mDNS hit's) is trusted.
                const knownSerial = serial && !isProbeAddressSerial(serial, address) ? serial : undefined;
                // mDNS path: serial is known upfront, save the label before connecting.
                if (knownSerial && label) {
                    db.devices.setLabel(userId, knownSerial, label);
                }
                const result = await this.adbClient.connect(address);
                const success = result.includes('connected');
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
                    try {
                        let realSerial = knownSerial;
                        if (!realSerial) {
                            const lookedUp = (
                                await this.adbClient.shell(address, 'getprop ro.serialno').catch(() => '')
                            ).trim();
                            if (lookedUp) realSerial = lookedUp;
                        }
                        const ip = hostOf(address);
                        // No MAC in a container: `ip neigh` is not in the image, and
                        // through docker's NAT it could not see a LAN device anyway.
                        const mac = (label || realSerial) && !inContainer() ? await resolveMac(ip) : null;
                        const scanAddress = await scanAddressFor(address, lookupIpv4);
                        // The device tracker may have read the serial while the
                        // lookups above were awaited. Asked after the last await,
                        // so its read cannot land between this check and the hold.
                        realSerial ??= serialReadOn(address);
                        if (realSerial) {
                            // A name held from an earlier connect first, so one typed now wins.
                            applyPendingLabels(db, address, realSerial);
                            if (label) db.devices.setLabel(userId, realSerial, label);
                            db.devices.claimAddress(realSerial, scanAddress, Date.now());
                            if (mac) db.devices.recordMac(realSerial, mac);
                        } else if (label) {
                            rememberPendingLabel(address, userId, { label, mac, scanAddress });
                        }
                        if (label && mac) {
                            db.devices.setLabel(userId, mac, label);
                        }
                    } catch {
                        // Serial or MAC lookup failed — partial persist is OK;
                        // user can edit label later from the card.
                    }
                }
                res.writeHead(success ? 200 : 500);
                res.end(JSON.stringify({ success, message: result.trim() }));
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
                if (outcome.success) forgetPendingLabels(address);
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
                const db = Config.getInstance().db;
                const userId = resolveUserId(req);
                // The copy a connect filed under the device's MAC follows the
                // serial: left alone, a rescan that reaches the device by MAC
                // would bring a cleared or old name back (row 19.5 follow-up).
                const mac = db.devices.getMac(serial);
                for (const key of mac ? [serial, mac] : [serial]) {
                    if (label) {
                        db.devices.setLabel(userId, key, label);
                    } else {
                        db.devices.deleteLabel(userId, key);
                    }
                }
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
                        log.error(`delete failed: ${filePath}: ${answer}`);
                        errors.push({
                            path: filePath,
                            error: failure,
                            ...(failure === NO_ANSWER && { unsure: true }),
                        });
                    } catch (err) {
                        log.error(`delete failed: ${(err as Error).message}`);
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
