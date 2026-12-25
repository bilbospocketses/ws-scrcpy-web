import { DeviceState } from '../../common/DeviceState';
import { isUniqueSerial } from '../../common/deviceSerial';
import { TypedEmitter } from '../../common/TypedEmitter';
import type GoogDeviceDescriptor from '../../types/GoogDeviceDescriptor';
import type { NetInterface } from '../../types/NetInterface';
import { AdbClient } from '../AdbClient';
import { inContainer } from '../api/containerGuard';
import { recordTrackerSighting } from '../api/deviceObserved';
import {
    applyPendingLabels,
    filePendingUnderTransport,
    forgetPendingLabels,
    forgetSerialReadOn,
    nextOrder,
} from '../api/pendingLabels';
import { Config } from '../Config';
import { Logger } from '../Logger';
import { lookupIpv4 } from '../network/lookupIpv4';
import { resolveMac } from '../network/MacResolver';
import { hostOf, scanAddressFor, transportRowKey } from '../network/scanIdentity';
import { shArg } from '../security/deviceInput';
import { classifyDeviceKind } from './deviceKind';
import { Properties } from './Properties';

import Timeout = NodeJS.Timeout;

enum PID_DETECTION {
    UNKNOWN = 0,
    PIDOF = 1,
    GREP_PS = 2,
    GREP_PS_A = 3,
    LS_PROC = 4,
}

export interface DeviceEvents {
    update: Device;
}

export class Device extends TypedEmitter<DeviceEvents> {
    private static readonly INITIAL_UPDATE_TIMEOUT = 1500;
    private static readonly MAX_UPDATES_COUNT = 7;
    private connected = true;
    private released = false;
    private pidDetectionVariant: PID_DETECTION = PID_DETECTION.UNKNOWN;
    private adbClient: AdbClient;
    private properties?: Record<string, string> | undefined;
    private updateTimeoutId?: Timeout | undefined;
    private updateTimeout = Device.INITIAL_UPDATE_TIMEOUT;
    private updateCount = 0;
    private throttleTimeoutId?: Timeout | undefined;
    private lastEmit = 0;
    /**
     * True once the tracker has read this transport's properties and recorded
     * what it read, since the transport last became a `device` (M11 fix 1).
     * Until then nobody knows which device answers here, so `SettingsApi` waits
     * for it (`whenSighted`) rather than file settings under the transport.
     */
    private sighted = false;
    private readonly sightingWaiters = new Set<(sighted: boolean) => void>();
    /**
     * Bumped on every `setState` (M11 fix 2). A property read captures it when
     * it starts; one that finishes after the transport changed state may have
     * read another device (DHCP reuse, a swapped cable), so it is discarded.
     */
    private stateGeneration = 0;
    public readonly TAG: string;
    public readonly descriptor: GoogDeviceDescriptor;

    constructor(
        public readonly udid: string,
        state: string,
    ) {
        super();
        this.TAG = `[${udid}]`;
        this.descriptor = {
            udid,
            state,
            interfaces: [],
            pid: -1,
            'wifi.interface': '',
            'ro.build.version.release': '',
            'ro.build.version.sdk': '',
            'ro.product.manufacturer': '',
            'ro.product.model': '',
            'ro.product.cpu.abi': '',
            'ro.serialno': '',
            'last.update.timestamp': 0,
            'screen.state': 'unknown',
        };
        this.adbClient = new AdbClient(Config.getInstance().adbPath);
        this.setState(state);
    }

    /** `listed`: when adb was asked for the list this state comes from (`nextOrder`). */
    public setState(state: string, listed: number = nextOrder()): void {
        this.stateGeneration++;
        this.sighted = false;
        this.descriptor['properties.read'] = false;
        if (state === 'device') {
            this.connected = true;
            this.properties = undefined;
            this.descriptor.pid = 0; // No persistent server — stream buttons always shown
        } else {
            this.connected = false;
            this.descriptor.pid = -1;
            // Whatever answers on this transport when it is a device again may
            // be another device (DHCP reuse, a swapped cable), so the serial read
            // on it goes: the client must not bind the card's settings to it and
            // `SettingsApi` must not resolve the transport to it (M11 fix 1, m5).
            this.descriptor['ro.serialno'] = '';
            forgetSerialReadOn(this.udid);
            this.settleSightingWaiters(false);
            // The transport is gone: a name still waiting on it must not land
            // on whatever device answers at this address next.
            if (state === DeviceState.DISCONNECTED) {
                try {
                    forgetPendingLabels(Config.getInstance().db, this.udid, listed);
                } catch {
                    /* best-effort: it may write names; never break device tracking */
                }
            }
        }
        this.descriptor.state = state;
        this.emitUpdate();
        this.fetchDeviceInfo();
    }

    public isConnected(): boolean {
        return this.connected;
    }

    /**
     * The tracker is stopping. Ends what this device still has pending, above
     * all the retries of a read, which go on for minutes on a phone with no
     * network address and kept the process alive that long. Nothing is read or
     * emitted afterwards.
     */
    public release(): void {
        this.released = true;
        this.connected = false;
        this.stateGeneration++;
        clearTimeout(this.updateTimeoutId);
        this.updateTimeoutId = undefined;
        clearTimeout(this.throttleTimeoutId);
        this.throttleTimeoutId = undefined;
        this.settleSightingWaiters(false);
    }

    /**
     * Resolves true once the tracker has read and recorded this transport's
     * properties (M11 fix 1), at once if it already has; false if the transport
     * is not a `device`, stops being one, or `timeoutMs` passes first. After
     * true, `serialReadOn(udid)` holds the device's serial, or nothing when it
     * reported none that names one device (`isUniqueSerial`). With no
     * `timeoutMs` it waits for one of the others, and holds no timer.
     */
    public whenSighted(timeoutMs?: number): Promise<boolean> {
        if (this.sighted) return Promise.resolve(true);
        if (!this.connected) return Promise.resolve(false);
        return new Promise((resolve) => {
            const settle = (sighted: boolean): void => {
                clearTimeout(timer);
                this.sightingWaiters.delete(settle);
                resolve(sighted);
            };
            const timer = timeoutMs === undefined ? undefined : setTimeout(() => settle(false), timeoutMs);
            this.sightingWaiters.add(settle);
        });
    }

    private settleSightingWaiters(sighted: boolean): void {
        for (const settle of [...this.sightingWaiters]) settle(sighted);
    }

    public async getPidOf(processName: string): Promise<number[] | undefined> {
        if (!this.connected) {
            return;
        }
        if (this.pidDetectionVariant === PID_DETECTION.UNKNOWN) {
            this.pidDetectionVariant = await this.findDetectionVariant();
        }
        switch (this.pidDetectionVariant) {
            case PID_DETECTION.PIDOF:
                return this.pidOf(processName);
            case PID_DETECTION.GREP_PS:
                return this.grepPs(processName);
            case PID_DETECTION.GREP_PS_A:
                return this.grepPs_A(processName);
            default:
                return this.listProc(processName);
        }
    }

    public killProcess(pid: number): Promise<string> {
        // Guard against a non-positive/non-integer pid reaching `kill` — a
        // negative value would target a process group (e.g. `kill -1` = all).
        if (!Number.isInteger(pid) || pid <= 0) {
            return Promise.reject(new Error(`invalid pid: ${pid}`));
        }
        const command = `kill ${pid}`;
        return this.runShellCommand(command);
    }

    public async runShellCommand(command: string): Promise<string> {
        return this.adbClient.shell(this.udid, command);
    }

    /** Long-running shell command via spawn (for processes that shouldn't block). */
    public runShellCommandSpawn(command: string): import('child_process').ChildProcess {
        return this.adbClient.shellSpawn(this.udid, command);
    }

    public async push(local: string, remote: string): Promise<void> {
        return this.adbClient.push(this.udid, local, remote);
    }

    public async getProperties(): Promise<Record<string, string> | undefined> {
        if (this.properties) {
            return this.properties;
        }
        if (!this.connected) {
            return;
        }
        const generation = this.stateGeneration;
        const properties = await this.adbClient.getProperties(this.udid);
        // The transport changed state while the read was out: what it read may
        // be the previous device, so it must not become the cache (M11 fix 2).
        if (generation !== this.stateGeneration) return;
        this.properties = properties;
        return this.properties;
    }

    private interfacesSort = (a: NetInterface, b: NetInterface): number => {
        if (a.name > b.name) {
            return 1;
        }
        if (a.name < b.name) {
            return -1;
        }
        return 0;
    };

    public async getNetInterfaces(): Promise<NetInterface[]> {
        if (!this.connected) {
            return [];
        }
        const list: NetInterface[] = [];
        const output = await this.runShellCommand(`ip -4 -f inet -o a | grep 'scope global'`);
        const lines = output.split('\n').filter((i: string) => !!i);
        lines.forEach((value: string) => {
            const temp = value.split(' ').filter((i: string) => !!i);
            const name = temp[1]!;
            const ipAndMask = temp[3]!;
            const ipv4 = ipAndMask.split('/')[0]!;
            list.push({ name, ipv4 });
        });
        return list.sort(this.interfacesSort);
    }

    private async pidOf(processName: string): Promise<number[]> {
        return this.runShellCommand(`pidof ${shArg(processName)}`)
            .then((output) => {
                return output
                    .split(' ')
                    .map((pid) => Number.parseInt(pid, 10))
                    .filter((num) => !Number.isNaN(num));
            })
            .catch(() => {
                return [];
            });
    }

    private filterPsOutput(processName: string, output: string): number[] {
        const list: number[] = [];
        const processes = output.split('\n');
        processes.forEach((line) => {
            const cols = line
                .trim()
                .split(' ')
                .filter((item) => item.length);
            if (cols[cols.length - 1] === processName) {
                const pid = Number.parseInt(cols[1]!, 10);
                if (!Number.isNaN(pid)) {
                    list.push(pid);
                }
            }
        });
        return list;
    }

    private async grepPs_A(processName: string): Promise<number[]> {
        return this.runShellCommand(`ps -A | grep ${shArg(processName)}`)
            .then((output) => {
                return this.filterPsOutput(processName, output);
            })
            .catch(() => {
                return [];
            });
    }

    private async grepPs(processName: string): Promise<number[]> {
        return this.runShellCommand(`ps | grep ${shArg(processName)}`)
            .then((output) => {
                return this.filterPsOutput(processName, output);
            })
            .catch(() => {
                return [];
            });
    }

    private async listProc(processName: string): Promise<number[]> {
        const find = 'find /proc -maxdepth 2 -name cmdline  2>/dev/null';
        const lines = await this.runShellCommand(
            `for L in \`${find}\`; do grep -sae ${shArg(`^${processName}`)} $L 2>&1 >/dev/null && echo $L; done`,
        );
        const re = /\/proc\/([0-9]+)\/cmdline/;
        const list: number[] = [];
        lines.split('\n').forEach((line) => {
            const trim = line.trim();
            const m = trim.match(re);
            if (m) {
                list.push(Number.parseInt(m[1]!, 10));
            }
        });
        return list;
    }

    private async executedWithoutError(command: string): Promise<boolean> {
        return this.runShellCommand(command)
            .then((output) => {
                const err = Number.parseInt(output, 10);
                return err === 0;
            })
            .catch(() => {
                return false;
            });
    }

    private async hasPs(): Promise<boolean> {
        return this.executedWithoutError('ps | grep init 2>&1 >/dev/null; echo $?');
    }

    private async hasPs_A(): Promise<boolean> {
        return this.executedWithoutError('ps -A | grep init 2>&1 >/dev/null; echo $?');
    }

    private async hasPidOf(): Promise<boolean> {
        const ok = await this.executedWithoutError('which pidof 2>&1 >/dev/null && echo $?');
        if (!ok) {
            return false;
        }
        return this.runShellCommand('echo $PPID; pidof init')
            .then((output) => {
                const pids = output.split('\n').filter((a) => a.length);
                if (pids.length < 2) {
                    return false;
                }
                const parentPid = pids[0]!.replaceAll('\r', '');
                const list = pids[1]!.split(' ');
                if (list.includes(parentPid)) {
                    return false;
                }
                return list.includes('1');
            })
            .catch(() => {
                return false;
            });
    }

    private async findDetectionVariant(): Promise<PID_DETECTION> {
        if (await this.hasPidOf()) {
            return PID_DETECTION.PIDOF;
        }
        if (await this.hasPs_A()) {
            return PID_DETECTION.GREP_PS_A;
        }
        if (await this.hasPs()) {
            return PID_DETECTION.GREP_PS;
        }
        return PID_DETECTION.LS_PROC;
    }

    private scheduleInfoUpdate(): void {
        if (this.updateTimeoutId) {
            return;
        }
        if (++this.updateCount > Device.MAX_UPDATES_COUNT) {
            Logger.for(this.TAG).error('The maximum number of attempts to fetch device info has been reached.');
            return;
        }
        this.updateTimeoutId = setTimeout(this.fetchDeviceInfo, this.updateTimeout);
        this.updateTimeout *= 2;
    }

    private fetchDeviceInfo = (): void => {
        if (this.connected) {
            // A read that finishes after `setState` ran again belongs to the
            // transport's previous state, maybe to another device: it records
            // nothing (M11 fix 2).
            const generation = this.stateGeneration;
            const propsPromise = this.getProperties().then((props) => {
                if (generation !== this.stateGeneration) return false;
                if (!props) return false;
                let changed = false;
                Properties.forEach((propName: keyof GoogDeviceDescriptor) => {
                    if (props[propName] !== this.descriptor[propName]) {
                        changed = true;
                        (this.descriptor[propName] as any) = props[propName];
                    }
                });
                // Record observed metadata (manufacturer/model) in the shared
                // devices table under the device's real serial, never the
                // transport id (M11) — best-effort; never break device tracking.
                try {
                    const serial = this.descriptor['ro.serialno'];
                    const bySerial = recordTrackerSighting(Config.getInstance().db, {
                        udid: this.udid,
                        serial,
                        manufacturer: this.descriptor['ro.product.manufacturer'] || null,
                        model: this.descriptor['ro.product.model'] || null,
                        at: Date.now(),
                    });
                    // A name typed at connect before this serial could be read
                    // is filed under it now, ahead of the update that makes the
                    // card fetch labels (row 19.5 follow-up). A placeholder
                    // serial many devices share keys nothing (M11 fix 1, m4).
                    if (bySerial) {
                        applyPendingLabels(Config.getInstance().db, this.udid, serial);
                        this.backfillMac(serial);
                        this.claimTransportAddress(serial);
                    } else {
                        this.keyByTransport();
                    }
                    this.sighted = true;
                    // The card shows a name kept under the transport only from
                    // here on, so it is told even if nothing else changed.
                    if (!this.descriptor['properties.read']) changed = true;
                    this.descriptor['properties.read'] = true;
                    this.settleSightingWaiters(true);
                } catch (err) {
                    Logger.for(this.TAG).warn(`what was read was not recorded: ${(err as Error)?.message ?? err}`);
                }
                if (changed) this.emitUpdate();
                return true;
            });
            const netIntPromise = this.updateInterfaces().then((interfaces) => {
                return !!interfaces.length;
            });
            // The retry bookkeeping is the newer state's to keep: a stale pass
            // neither reschedules nor resets its timers (M11 fix 2).
            Promise.all([propsPromise, netIntPromise])
                .then((results) => {
                    if (generation !== this.stateGeneration) return;
                    this.updateTimeoutId = undefined;
                    const failedCount = results.filter((result) => !result).length;
                    if (!failedCount) {
                        this.updateCount = 0;
                        this.updateTimeout = Device.INITIAL_UPDATE_TIMEOUT;
                    } else {
                        this.scheduleInfoUpdate();
                    }
                })
                .catch(() => {
                    if (generation !== this.stateGeneration) return;
                    this.updateTimeoutId = undefined;
                    this.scheduleInfoUpdate();
                });
        } else {
            this.updateCount = 0;
            this.updateTimeout = Device.INITIAL_UPDATE_TIMEOUT;
            this.updateTimeoutId = undefined;
            this.emitUpdate();
        }
    };

    /**
     * A name filed under this device's MAC before schema v3 has no `devices.mac`
     * link, so a clear or rename on the card would leave that copy until the
     * next connect recorded the MAC. Record it when the tracker sees the device
     * instead: off a container, for a TCP transport (its udid is the address),
     * and only while no MAC is recorded. Best-effort, like the rest of the read.
     */
    private backfillMac(serial: string): void {
        const db = Config.getInstance().db;
        if (inContainer() || !/:\d+$/.test(this.udid) || db.devices.getMac(serial)) return;
        resolveMac(hostOf(this.udid))
            .then((mac) => {
                if (mac && !db.devices.getMac(serial)) db.devices.recordMac(serial, mac);
            })
            .catch(() => {
                /* best-effort */
            });
    }

    /**
     * Record the address a TCP transport answers at against the device's serial,
     * in the form a scan hit carries, as a connect does (M11): a hostname is
     * resolved to its IPv4, an IPv4 or bracketed IPv6 literal is kept as it is
     * (`scanAddressFor`). A rescan joins its hit to the device by this address,
     * which is how it finds the remembered model. A USB transport has no
     * address. Best-effort, and skipped if the transport went away meanwhile
     * or now answers with another device's serial (M11 fix 1, m3).
     */
    private claimTransportAddress(serial: string): void {
        if (!/:\d+$/.test(this.udid)) return;
        scanAddressFor(this.udid, lookupIpv4)
            .then((address) => {
                if (this.connected && this.descriptor['ro.serialno'] === serial) {
                    Config.getInstance().db.devices.claimAddress(serial, address, Date.now());
                }
            })
            .catch(() => {
                /* best-effort */
            });
    }

    /**
     * True once this transport was read and its device has no serial that names
     * it, so its name and settings are keyed by the transport (issue 1003).
     */
    public isKeyedByTransport(): boolean {
        return this.sighted && !isUniqueSerial(this.descriptor['ro.serialno']);
    }

    /**
     * The device here has no serial that names it: file a name typed at connect
     * under the transport (issue 1003). No model means the properties came back
     * empty, so its serial may only be late.
     */
    public keyByTransport(): void {
        const answered = Boolean(this.descriptor['ro.product.model']);
        filePendingUnderTransport(Config.getInstance().db, this.udid, answered);
        this.claimOwnTransport();
    }

    /**
     * Take the address of a device keyed by its transport (issue 1003) from
     * whichever device had it before, so a rescan does not offer that one's
     * name, and record it against the transport once that has a name, so the
     * rescan offers this one. The row has a key of its own (`transportRowKey`):
     * one under the bare transport id is a pre-M11 row, whose settings the next
     * device with a serial adopts (`adoptTransportSettings`). A transport nobody
     * named writes no row. Best-effort.
     */
    public claimOwnTransport(): void {
        const model = this.descriptor['ro.product.model'];
        if (!/:\d+$/.test(this.udid) || !model) return;
        const db = Config.getInstance().db;
        const generation = this.stateGeneration;
        const row = transportRowKey(this.udid);
        scanAddressFor(this.udid, lookupIpv4)
            .then((address) => {
                if (generation !== this.stateGeneration) return;
                db.devices.releaseAddress(address, row);
                if (!db.devices.hasLabel(this.udid)) return;
                const manufacturer = this.descriptor['ro.product.manufacturer'] || null;
                db.devices.upsertDevice({ serial: row, manufacturer, model });
                db.devices.claimAddress(row, address, Date.now());
            })
            .catch(() => {
                /* best-effort */
            });
    }

    private emitUpdate(setUpdateTime = true): void {
        if (this.released) return;
        const THROTTLE = 300;
        const now = Date.now();
        const time = now - this.lastEmit;
        if (setUpdateTime) {
            this.descriptor['last.update.timestamp'] = now;
        }
        // A negative gap is the wall clock stepping backwards. Waiting it out
        // would hide this device's updates for the length of the step.
        if (time > THROTTLE || time < 0) {
            this.lastEmit = now;
            this.emit('update', this);
            return;
        }
        if (!this.throttleTimeoutId) {
            this.throttleTimeoutId = setTimeout(() => {
                delete this.throttleTimeoutId;
                this.emitUpdate(false);
            }, THROTTLE - time);
        }
    }

    public async checkScreenState(): Promise<void> {
        if (!this.connected) return;
        try {
            const output = await this.runShellCommand('dumpsys power 2>/dev/null | grep mWakefulness');
            const newState: 'awake' | 'asleep' = output.includes('Awake') ? 'awake' : 'asleep';
            if (this.descriptor['screen.state'] !== newState) {
                this.descriptor['screen.state'] = newState;
                this.emitUpdate();
            }
        } catch {
            // Device not responding — leave state unchanged
        }
    }

    public async detectDeviceKind(): Promise<void> {
        if (this.descriptor.deviceKind) return;
        if (!this.connected) return;
        // Each shell is wrapped individually because some commands exit non-zero
        // even when they produce a valid answer (e.g. `pm has-feature` returns 1
        // when the feature is absent on some Android versions). Swallowing per-call
        // means one ignorable exit doesn't scuttle the whole detection pass.
        const safe = (cmd: string) => this.runShellCommand(cmd).catch(() => '');
        const [characteristics, leanback, sizeOut, densityOut] = await Promise.all([
            safe('getprop ro.build.characteristics'),
            safe('pm has-feature android.software.leanback'),
            safe('wm size'),
            safe('wm density'),
        ]);
        const kind = classifyDeviceKind(characteristics, leanback, sizeOut, densityOut);
        if (kind) {
            this.descriptor.deviceKind = kind;
            this.emitUpdate();
        }
    }

    public async updateInterfaces(): Promise<NetInterface[]> {
        return this.getNetInterfaces().then((interfaces) => {
            let changed = false;
            const old = this.descriptor.interfaces;
            if (old.length !== interfaces.length) {
                changed = true;
            } else {
                old.forEach((value, idx) => {
                    if (value.name !== interfaces[idx]!.name || value.ipv4 !== interfaces[idx]!.ipv4) {
                        changed = true;
                    }
                });
            }
            if (changed) {
                this.descriptor.interfaces = interfaces;
                this.emitUpdate();
            }
            return this.descriptor.interfaces;
        });
    }
}
