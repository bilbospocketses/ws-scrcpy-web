import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue 1003: two redroid containers that set no ro.serialno could not be
// named. A device whose serial names no single device (none, or a placeholder
// many share) is named under its adb transport, as its stream settings are.
const { resolveMac, dnsLookup } = vi.hoisted(() => ({
    resolveMac: vi.fn(async (_ip: string): Promise<string | null> => null),
    dnsLookup: vi.fn(async (_host: string, _opts: unknown): Promise<{ address: string; family: number }> => {
        throw new Error('ENOTFOUND');
    }),
}));
vi.mock('../network/MacResolver', () => ({ resolveMac }));
vi.mock('dns/promises', () => ({ lookup: dnsLookup }));
/** Who the requests come from; unset, the real resolver answers (the implicit admin). */
const currentUser = vi.hoisted(() => ({ id: undefined as number | undefined }));
vi.mock('../auth/currentUser', async (original) => {
    const real = await original<typeof import('../auth/currentUser')>();
    return { ...real, resolveUserId: (req: never) => currentUser.id ?? real.resolveUserId(req) };
});

import { waitFor } from '../../testSupport/waitFor';
import { AdbClient } from '../AdbClient';
import { DeviceDiscoveryApi } from '../api/DeviceDiscoveryApi';
import {
    _resetPendingLabelsForTest,
    applyPendingLabels,
    fileName,
    forgetPendingLabels,
    holdName,
    serialReadOn,
} from '../api/pendingLabels';
import { SettingsApi } from '../api/SettingsApi';
import { Config } from '../Config';
import { IMPLICIT_ADMIN_ID } from '../db/constants';
import { EnvName } from '../EnvName';
import { Device } from '../goog-device/Device';
import { ControlCenter } from '../goog-device/services/ControlCenter';
import { resolveHitIdentity } from '../network/scanIdentity';
import { makeReqRes } from './helpers/httpMock';

const SERIAL = 'R5CN30ABCDE';
const PLACEHOLDER = '0123456789ABCDEF';
const MAC = 'aa:bb:cc:dd:ee:ff';
const A = '10.0.0.5:5555';
const B = '10.0.0.6:5555';
const KEYLESS = ['', PLACEHOLDER, 'unknown', 'EMULATOR37X1X11X0'];
/** What adbd advertises over mDNS for a device with no serial: a fixed word, or a random id over TLS. */
const ADVERTISED = ['unidentified', 'Qx7Zk2LmP0aB9dEf'];
/** A device whose `getprop` prints nothing at all yet, so it said nothing about its serial. */
const NO_ANSWER = '(no answer)';

const tmpDirs: string[] = [];
const saved = {
    CONFIG: process.env[EnvName.CONFIG_PATH],
    DEPS: process.env['DEPS_PATH'],
    DOCKER: process.env['WS_SCRCPY_DOCKER'],
};
/** What the tracker holds, and what `getprop` answers per transport (undefined: it fails). */
const live = new Map<string, Device>();
const serials = new Map<string, string | undefined>();

function setup(where: 'host' | 'container' = 'container'): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-noserial-'));
    tmpDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ webPort: 8000 }));
    process.env[EnvName.CONFIG_PATH] = path.join(dir, 'config.json');
    process.env['DEPS_PATH'] = path.join(dir, 'deps');
    if (where === 'container') process.env['WS_SCRCPY_DOCKER'] = '1';
    else delete process.env['WS_SCRCPY_DOCKER'];
    Config._resetForTest();
    resolveMac.mockImplementation(async () => (where === 'host' ? MAC : null));
    vi.spyOn(AdbClient.prototype, 'connect').mockImplementation(async (a: string) => `connected to ${a}`);
    vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(async (udid: string, cmd: string) => {
        if (cmd === 'getprop ro.serialno') {
            const serial = serials.get(udid);
            if (serial === undefined) throw new Error('adb: device unauthorized.');
            return serial === NO_ANSWER ? '' : `${serial}\n`;
        }
        if (cmd.startsWith('ip -4')) return '34: eth0    inet 10.0.0.5/24 brd 10.0.0.255 scope global eth0\n';
        throw new Error(`unexpected shell: ${cmd}`);
    });
    vi.spyOn(AdbClient.prototype, 'getProperties').mockImplementation(async (udid: string) => {
        const serial = serials.get(udid);
        if (serial === undefined) throw new Error('adb: device unauthorized.');
        if (serial === NO_ANSWER) return {};
        return { ...(serial ? { 'ro.serialno': serial } : {}), 'ro.product.model': 'redroid12' };
    });
    vi.spyOn(ControlCenter, 'hasInstance').mockReturnValue(true);
    vi.spyOn(ControlCenter, 'getInstance').mockReturnValue({
        getDevice: (udid: string) => live.get(udid),
    } as unknown as ControlCenter);
}

afterEach(() => {
    vi.restoreAllMocks();
    resolveMac.mockReset();
    dnsLookup.mockReset();
    live.clear();
    serials.clear();
    currentUser.id = undefined;
    _resetPendingLabelsForTest();
    Config._resetForTest();
    for (const [k, v] of [
        [EnvName.CONFIG_PATH, saved.CONFIG],
        ['DEPS_PATH', saved.DEPS],
        ['WS_SCRCPY_DOCKER', saved.DOCKER],
    ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
}

/** The device tracker sees `udid` as a device and reads `serial` on it. */
async function sight(udid: string, serial: string): Promise<Device> {
    serials.set(udid, serial);
    const device = new Device(udid, 'device');
    live.set(udid, device);
    await waitFor(async () => expect(await device.whenSighted(10)).toBe(true));
    await settle();
    return device;
}

/** The tracker sees the transport go away, as `ControlCenter.handleConnected` does. */
function lose(udid: string): void {
    live.get(udid)?.setState('disconnected');
    live.delete(udid);
}

async function connect(body: { address: string; serial?: string; label?: string }): Promise<number> {
    const r = makeReqRes('POST', '/api/devices/connect', body);
    await new DeviceDiscoveryApi().handle(r.req, r.res);
    return r.getStatus();
}

async function put(serial: string, label: string, waitMs?: number) {
    const r = makeReqRes('PUT', '/api/devices/labels', { serial, label });
    await new DeviceDiscoveryApi(waitMs).handle(r.req, r.res);
    await settle();
    return r;
}

async function patchSettings(udid: string, body: Record<string, unknown>): Promise<void> {
    const r = makeReqRes('PATCH', `/api/settings/device?udid=${encodeURIComponent(udid)}`, body);
    await new SettingsApi().handle(r.req, r.res);
    expect(r.getStatus()).toBe(200);
}

const settingsUnder = (key: string) => Config.getInstance().db.devices.getDeviceSettings(IMPLICIT_ADMIN_ID, key);

async function labels(): Promise<Record<string, string>> {
    const r = makeReqRes('GET', '/api/devices/labels');
    await new DeviceDiscoveryApi().handle(r.req, r.res);
    return r.getJson() as Record<string, string>;
}

/** What a rescan's TCP hit at `address` offers as the name, wired as `index.ts` wires the scanner. */
function rescan(address: string, mac: string | null = null, hitSerial = address): string {
    const db = Config.getInstance().db;
    return resolveHitIdentity({
        address,
        hitSerial,
        mac,
        labelFor: (key) => db.devices.getLabel(IMPLICIT_ADMIN_ID, key),
        deviceByAddress: (a) => {
            const found = db.devices.findByAddress(a);
            return found ? { serial: found.serial, model: found.model } : undefined;
        },
    }).label;
}

describe('a name typed at connect for a device with no serial of its own', () => {
    for (const serial of KEYLESS) {
        it(`reaches the card, and two such devices keep different names (${serial || 'no serial'})`, async () => {
            setup();
            serials.set(A, serial);
            serials.set(B, serial);

            expect(await connect({ address: A, serial: A, label: 'one' })).toBe(200);
            await sight(A, serial);
            expect(await connect({ address: B, label: 'two' })).toBe(200);
            await sight(B, serial);

            expect(await labels()).toEqual({ [A]: 'one', [B]: 'two' });
            expect(rescan(A)).toBe('one');
            expect(rescan(B)).toBe('two');
        });
    }

    it('is filed at once when the tracker read the device before the name was held', async () => {
        setup();
        await sight(A, '');

        await connect({ address: A, label: 'one' });

        expect(await labels()).toEqual({ [A]: 'one' });
    });

    it('waits while nobody has read the device yet', async () => {
        setup();
        serials.set(A, '');

        await connect({ address: A, label: 'one' });

        expect(await labels()).toEqual({});
    });

    it('an mDNS hit that advertises a placeholder does not file the name under it', async () => {
        setup();
        serials.set(A, PLACEHOLDER);

        await connect({ address: A, serial: PLACEHOLDER, label: 'one' });
        await sight(A, PLACEHOLDER);

        expect(await labels()).toEqual({ [A]: 'one' });
    });

    it('leaves no copy under the MAC, which containers behind one host share (host)', async () => {
        setup('host');
        serials.set(A, '');

        await connect({ address: A, label: 'one' });
        await sight(A, '');

        expect(await labels()).toEqual({ [A]: 'one' });
    });

    it('a reconnect does not bring the typed name back over a rename on the card', async () => {
        setup();
        serials.set(A, '');
        await connect({ address: A, label: 'one' });
        const device = await sight(A, '');
        await put(A, 'renamed');

        device.setState('offline');
        device.setState('device');
        await waitFor(async () => expect(await device.whenSighted(10)).toBe(true));
        await settle();

        expect(await labels()).toEqual({ [A]: 'renamed' });
    });
});

describe('a serial that is only late', () => {
    it('takes the name, and a rename made meanwhile, from the address', async () => {
        setup();
        serials.set(A, NO_ANSWER);
        await connect({ address: A, label: 'typed' });
        const device = await sight(A, NO_ANSWER);
        expect(await labels()).toEqual({ [A]: 'typed' });
        await put(A, 'renamed');

        device.setState('offline');
        serials.set(A, SERIAL);
        device.setState('device');
        await waitFor(async () => expect(await labels()).toEqual({ [SERIAL]: 'renamed' }));
    });

    it('a name typed on the card before the serial is read waits for it and lands under the serial', async () => {
        setup();
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => (release = r));
        vi.spyOn(AdbClient.prototype, 'getProperties').mockImplementation(async () => {
            await gate;
            return { 'ro.serialno': SERIAL, 'ro.product.model': 'Pixel 7' };
        });
        live.set(A, new Device(A, 'device'));

        const done = put(A, 'typed', 60_000);
        await settle();
        release();

        expect((await done).getStatus()).toBe(200);
        expect(await labels()).toEqual({ [SERIAL]: 'typed' });
    });

    it('if it is not read in time the save is refused and nothing is filed', async () => {
        setup();
        vi.spyOn(AdbClient.prototype, 'getProperties').mockImplementation(() => new Promise(() => undefined));
        live.set(A, new Device(A, 'device'));

        const r = await put(A, 'typed', 20);

        expect(r.getStatus()).toBe(503);
        expect(r.getHeader('Retry-After')).toBe('1');
        expect(await labels()).toEqual({});
    });
});

describe('an mDNS-advertised serial is only a hint; what the device reports wins', () => {
    for (const hint of ADVERTISED) {
        it(`a device with no serial is named by its address, on the card and in a rescan (${hint})`, async () => {
            setup('host');
            serials.set(A, '');
            serials.set(B, '');

            await connect({ address: A, serial: hint, label: 'one' });
            await sight(A, '');
            await connect({ address: B, serial: hint, label: 'two' });
            await sight(B, '');

            expect(await labels()).toEqual({ [A]: 'one', [B]: 'two' });
            expect(rescan(A, MAC, hint)).toBe('one');
            expect((await put(A, 'renamed')).getStatus()).toBe(200);
            expect(await labels()).toEqual({ [A]: 'renamed', [B]: 'two' });
        });

        it(`also when the tracker read it before the connect answered (${hint})`, async () => {
            setup();
            await sight(A, '');

            await connect({ address: A, serial: hint, label: 'one' });

            expect(await labels()).toEqual({ [A]: 'one' });
        });

        it(`its stream settings are kept under its address (${hint})`, async () => {
            setup();
            serials.set(A, '');
            await connect({ address: A, serial: hint });
            expect(serialReadOn(A)).toBeUndefined();
            await sight(A, '');

            await patchSettings(A, { video: { fit: true } });

            expect(settingsUnder(A)).toEqual({ video: { fit: true } });
            expect(settingsUnder(hint)).toEqual({});
        });
    }

    it('a serial noted earlier for the address is cleared when the device reports none', async () => {
        setup();
        const db = Config.getInstance().db;
        applyPendingLabels(db, A, SERIAL);
        await sight(A, '');
        expect(serialReadOn(A)).toBeUndefined();
    });

    it('a stale advertisement: the name goes to the device that answers, and the other keeps its own', async () => {
        setup();
        Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, 'OTHER0SERIAL', 'other');
        serials.set(A, SERIAL);

        await connect({ address: A, serial: 'OTHER0SERIAL', label: 'typed' });
        await sight(A, SERIAL);

        expect(await labels()).toEqual({ OTHER0SERIAL: 'other', [SERIAL]: 'typed' });
        expect(Config.getInstance().db.devices.findByAddress(A)?.serial).toBe(SERIAL);
    });

    it('one the device confirms keeps the name typed at connect, over an older one', async () => {
        setup();
        Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'old');
        await connect({ address: A, serial: SERIAL, label: 'typed' });
        await sight(A, SERIAL);

        expect(await labels()).toEqual({ [SERIAL]: 'typed' });
        expect(rescan(A)).toBe('typed');
    });
});

describe('a name under an advertised serial is taken back unless the device confirms it', () => {
    // OTHER is another device, with a name of its own, that a hit at A wrongly
    // advertises. Each way the wait can end must leave it that name.
    const OTHER = 'OTHER0SERIAL';
    const nameOf = (serial: string, user = IMPLICIT_ADMIN_ID) => Config.getInstance().db.devices.getLabel(user, serial);

    function setupOther(where: 'host' | 'container' = 'container'): void {
        setup(where);
        Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, OTHER, 'other');
    }

    async function connectFails(body: { address: string; serial?: string; label?: string }): Promise<void> {
        const spy = vi.spyOn(AdbClient.prototype, 'connect').mockResolvedValueOnce('failed to connect');
        expect(await connect(body)).toBe(500);
        expect(spy).toHaveBeenCalled();
    }

    /** Connect from the wrong hit; the device at A has not answered. */
    async function waiting(label = 'one'): Promise<void> {
        await connect({ address: A, serial: OTHER, label });
        expect(nameOf(OTHER)).toBe(label);
    }

    const endings: Record<string, () => Promise<unknown>> = {
        'the device answers with another serial': () => sight(A, SERIAL),
        'the device answers without one': () => sight(A, ''),
        'a second connect, added by hand': () => connect({ address: A, label: 'two' }),
        'a second connect, from another hit': () => connect({ address: A, serial: 'THIRD0SERIAL', label: 'two' }),
        'the user disconnects it': async () => {
            vi.spyOn(AdbClient.prototype, 'disconnect').mockResolvedValue(`disconnected ${A}`);
            const r = makeReqRes('POST', '/api/devices/disconnect', { address: A });
            await new DeviceDiscoveryApi().handle(r.req, r.res);
            expect(r.getStatus()).toBe(200);
        },
        'adb loses it': async () => {
            live.set(A, new Device(A, 'unauthorized'));
            lose(A);
        },
        'ten minutes pass': async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(Date.now() + 11 * 60 * 1000);
            await connect({ address: B, label: 'unrelated' });
        },
    };
    afterEach(() => {
        vi.useRealTimers();
    });

    for (const [how, end] of Object.entries(endings)) {
        it(`${how}`, async () => {
            setupOther();
            await waiting();
            await end();
            expect(nameOf(OTHER)).toBe('other');
        });

        it(`${how}, after two connects from the same hit`, async () => {
            setupOther();
            await waiting('one');
            await waiting('two');
            await end();
            expect(nameOf(OTHER)).toBe('other');
        });

        it(`${how}, after a connect that failed`, async () => {
            setupOther();
            await connectFails({ address: A, serial: OTHER, label: 'one' });
            expect(nameOf(OTHER)).toBe('one');
            await end();
            expect(nameOf(OTHER)).toBe('other');
        });

        for (const renamed of ['renamed', 'one']) {
            it(`${how}: a rename in the meantime stays (${renamed})`, async () => {
                setupOther();
                await waiting('one');
                expect((await put(OTHER, renamed)).getStatus()).toBe(200);
                await end();
                expect(nameOf(OTHER)).toBe(renamed);
            });
        }

        it(`${how}: a name cleared in the meantime stays cleared`, async () => {
            setupOther();
            await waiting();
            await put(OTHER, '');
            await end();
            expect(nameOf(OTHER)).toBeUndefined();
        });
    }

    it('the tracker reads the device while a second connect from the same hit is still looking up its MAC', async () => {
        setupOther('host');
        await waiting('one');
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => (release = r));
        resolveMac.mockImplementation(async () => {
            await gate;
            return MAC;
        });

        const second = connect({ address: A, serial: OTHER, label: 'two' });
        await waitFor(() => expect(nameOf(OTHER)).toBe('two'));
        await sight(A, SERIAL);
        release();
        await second;

        expect(await labels()).toEqual({ [OTHER]: 'other', [SERIAL]: 'two', [MAC]: 'two' });
    });

    it('a rename made while the connect is still looking up the MAC stays', async () => {
        setup('host');
        await sight(SERIAL, SERIAL);
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => (release = r));
        resolveMac.mockImplementation(async () => {
            await gate;
            return MAC;
        });

        const connecting = connect({ address: A, serial: SERIAL, label: 'typed' });
        await waitFor(() => expect(nameOf(SERIAL)).toBe('typed'));
        await sight(A, SERIAL);
        await put(SERIAL, 'renamed');
        release();
        await connecting;

        expect(nameOf(SERIAL)).toBe('renamed');
        expect(nameOf(MAC)).toBe('renamed');
    });

    it('adb losing the old connection while the new one is made does not lose the name', async () => {
        setup();
        serials.set(A, SERIAL);
        live.set(A, new Device(A, 'offline'));
        vi.spyOn(AdbClient.prototype, 'connect').mockImplementationOnce(async () => {
            lose(A);
            return `connected to ${A}`;
        });

        await connect({ address: A, serial: SERIAL, label: 'typed' });
        await sight(A, SERIAL);

        expect(nameOf(SERIAL)).toBe('typed');
    });

    // On a host the typed name is also copied under the MAC. OTHER is on record
    // with that MAC, so what the copy replaced is OTHER's own name.
    const macAfter: Record<string, string> = {
        'the device answers with another serial': 'one',
        'the device answers without one': 'other',
        'a second connect, added by hand': 'two',
        'a second connect, from another hit': 'two',
        'the user disconnects it': 'other',
        'adb loses it': 'other',
        'ten minutes pass': 'other',
    };
    for (const [how, end] of Object.entries(endings)) {
        it(`${how}: what is left under the MAC (host)`, async () => {
            setupOther('host');
            resolveMac.mockImplementation(async (ip) => (ip === '10.0.0.5' ? MAC : null));
            const db = Config.getInstance().db;
            db.devices.recordMac(OTHER, MAC);
            db.devices.setLabel(IMPLICIT_ADMIN_ID, MAC, 'other');
            await waiting('one');
            expect(nameOf(MAC)).toBe('one');
            await end();
            expect(nameOf(MAC)).toBe(macAfter[how]);
        });
    }

    it('a device that answers after ten minutes with another serial leaves nothing of the name (host)', async () => {
        setupOther('host');
        await waiting('one');
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 11 * 60 * 1000);
        await sight(A, SERIAL);
        expect(await labels()).toEqual({ [OTHER]: 'other' });
    });

    describe('something happens while the connect is still running', () => {
        /** `adb connect` to A returns only after `meanwhile`, in which the tracker drops an old connection there. */
        function duringConnect(meanwhile: () => Promise<unknown>): void {
            live.set(A, new Device(A, 'offline'));
            vi.spyOn(AdbClient.prototype, 'connect').mockImplementationOnce(async () => {
                lose(A);
                await meanwhile();
                return `connected to ${A}`;
            });
        }

        const newer: [string, string | undefined, () => Promise<unknown>][] = [
            ['a rename', 'renamed', () => put(SERIAL, 'renamed')],
            ['a clear', undefined, () => put(SERIAL, '')],
            [
                'a newer name confirmed at another address',
                'two',
                async () => {
                    await connect({ address: B, serial: SERIAL, label: 'two' });
                    await sight(B, SERIAL);
                },
            ],
        ];
        for (const [what, name, meanwhile] of newer) {
            it(`${what} stays, now and when a later wait on the serial ends`, async () => {
                setup('host');
                Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'original');
                duringConnect(meanwhile);
                await connect({ address: A, serial: SERIAL, label: 'one' });
                expect(nameOf(SERIAL)).toBe(name);
                await sight(A, SERIAL);
                expect(nameOf(SERIAL)).toBe(name);
                expect(nameOf(MAC)).toBe(name);

                await connect({ address: '10.0.0.7:5555', serial: SERIAL, label: 'three' });
                live.set('10.0.0.7:5555', new Device('10.0.0.7:5555', 'unauthorized'));
                lose('10.0.0.7:5555');
                expect(nameOf(SERIAL)).toBe(name);
                expect(nameOf(MAC)).toBe(name);
            });
        }

        /** Connect to A with the MAC lookup held open; returns once `adb connect` has returned. */
        async function lookingUp(body: { serial?: string; label: string }): Promise<() => Promise<unknown>> {
            let release: () => void = () => undefined;
            const gate = new Promise<void>((r) => (release = r));
            resolveMac.mockClear();
            resolveMac.mockImplementationOnce(async () => {
                await gate;
                return MAC;
            });
            const done = connect({ address: A, ...body });
            await waitFor(() => expect(resolveMac).toHaveBeenCalled());
            return () => {
                release();
                return done;
            };
        }

        /** The real tracker, with `adb devices` answered by the test. */
        async function tracker() {
            const center = new (ControlCenter as unknown as new () => ControlCenter)();
            vi.spyOn(ControlCenter, 'getInstance').mockReturnValue(center);
            const devices = vi.spyOn(AdbClient.prototype, 'devices');
            const poll = async (list: Promise<string[]>, state: string) => {
                devices.mockImplementationOnce(async () => (await list).map((serial) => ({ serial, state })));
                await (center as unknown as { pollDevices(): Promise<void> }).pollDevices();
            };
            await poll(Promise.resolve([A]), 'offline');
            expect(center.getDevice(A)).toBeDefined();
            return { center, poll };
        }

        for (const serial of [OTHER, undefined]) {
            const from = serial ? 'from a hit' : 'added by hand';
            const ends: Record<string, () => Promise<unknown>> = {
                'the user disconnects it': endings['the user disconnects it']!,
                'ten minutes pass': endings['ten minutes pass']!,
            };
            for (const [how, end] of Object.entries(ends)) {
                it(`${how} during the lookups: the name does not come back (${from})`, async () => {
                    setupOther('host');
                    Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'phone');
                    const finish = await lookingUp({ label: 'one', ...(serial ? { serial } : {}) });
                    await end();
                    await finish();
                    expect(nameOf(OTHER)).toBe('other');
                    await sight(A, SERIAL);
                    expect(nameOf(SERIAL)).toBe('phone');
                    expect(nameOf(OTHER)).toBe('other');
                    expect(nameOf(MAC)).not.toBe('one');
                });
            }

            it(`adb loses the new connection during the lookups: the name does not come back (${from})`, async () => {
                setupOther('host');
                Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'phone');
                const { center, poll } = await tracker();
                const finish = await lookingUp({ label: 'one', ...(serial ? { serial } : {}) });
                await poll(Promise.resolve([]), 'device');
                expect(center.getDevice(A)).toBeUndefined();
                await finish();
                expect(nameOf(OTHER)).toBe('other');

                serials.set(A, SERIAL);
                await poll(Promise.resolve([A]), 'device');
                await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
                expect(nameOf(SERIAL)).toBe('phone');
            });
        }

        for (const serial of [SERIAL, undefined]) {
            it(`the end of the OLD connection, noticed only during the lookups, does not lose the name (${serial ? 'from a hit' : 'added by hand'})`, async () => {
                setup('host');
                const { center, poll } = await tracker();
                let list: (serials: string[]) => void = () => undefined;
                // adb was asked for its list before the connect.
                const late = poll(new Promise((r) => (list = r)), 'device');
                const finish = await lookingUp({ label: 'typed', ...(serial ? { serial } : {}) });
                list([]);
                await late;
                expect(center.getDevice(A)).toBeUndefined();
                await finish();

                serials.set(A, SERIAL);
                await poll(Promise.resolve([A]), 'device');
                await waitFor(() => expect(nameOf(SERIAL)).toBe('typed'));
                await settle();
                expect(await labels()).toEqual({ [SERIAL]: 'typed', [MAC]: 'typed' });
            });
        }
    });

    it('a name older than the one on file is neither shown nor kept waiting', () => {
        setup();
        const db = Config.getInstance().db;
        const older = { label: 'one', typed: 1, advertised: SERIAL, mac: null, scanAddress: A };
        fileName(db, IMPLICIT_ADMIN_ID, SERIAL, 'renamed', 2);

        holdName(db, A, IMPLICIT_ADMIN_ID, older);
        expect(nameOf(SERIAL)).toBe('renamed');
        applyPendingLabels(db, A, SERIAL);
        expect(nameOf(SERIAL)).toBe('renamed');

        holdName(db, B, IMPLICIT_ADMIN_ID, { ...older, label: 'three', typed: 3, scanAddress: B });
        expect(nameOf(SERIAL)).toBe('three');
        forgetPendingLabels(db, B);
        expect(nameOf(SERIAL)).toBe('renamed');
    });

    it('a connect with no name keeps the one still waiting', async () => {
        setup('host');
        await connect({ address: A, label: 'one' });
        await connect({ address: A, serial: SERIAL });
        await sight(A, SERIAL);
        expect(await labels()).toEqual({ [SERIAL]: 'one', [MAC]: 'one' });
    });

    it('a connect that throws leaves the name shown, and it is taken back like any other', async () => {
        setupOther();
        vi.spyOn(AdbClient.prototype, 'connect').mockRejectedValueOnce(new Error('adb is gone'));
        expect(await connect({ address: A, serial: OTHER, label: 'one' })).toBe(500);
        expect(nameOf(OTHER)).toBe('one');
        await sight(A, SERIAL);
        expect(await labels()).toEqual({ [OTHER]: 'other' });
    });

    it('a failed connect names nobody when the device there answers nothing', async () => {
        setupOther();
        await connectFails({ address: A, serial: OTHER, label: 'one' });
        await sight(A, NO_ANSWER);
        expect(await labels()).toEqual({ [OTHER]: 'other' });
    });

    it('the name waits while the device is unauthorized and offline', async () => {
        setup();
        await connect({ address: A, label: 'typed' });
        const device = new Device(A, 'unauthorized');
        live.set(A, device);
        device.setState('offline');
        serials.set(A, SERIAL);
        device.setState('device');
        await waitFor(() => expect(nameOf(SERIAL)).toBe('typed'));
    });

    it('a restart keeps the name shown, whoever answers after it', async () => {
        setupOther('host');
        await waiting('one');
        _resetPendingLabelsForTest();
        await sight(A, SERIAL);
        expect(await labels()).toEqual({ [OTHER]: 'one', [MAC]: 'one' });
    });

    it('a settings reset in the meantime is not undone', async () => {
        setupOther('host');
        await waiting('one');
        Config.getInstance().db.devices.clearForUser(IMPLICIT_ADMIN_ID);
        await endings['the user disconnects it']!();
        expect(await labels()).toEqual({});
    });

    it('a device that answers without a serial after ten minutes is not named (host)', async () => {
        setupOther('host');
        await waiting('one');
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 11 * 60 * 1000);
        await sight(A, '');
        expect(await labels()).toEqual({ [OTHER]: 'other' });
    });

    it('a name filed under the address after an empty answer stays there when the device goes', async () => {
        setup('host');
        await connect({ address: A, label: 'typed' });
        await sight(A, NO_ANSWER);
        lose(A);
        expect(await labels()).toEqual({ [A]: 'typed' });
    });

    it('a name typed at connect replaces the one a serial-less device has', async () => {
        setup();
        await sight(A, '');
        await put(A, 'old');
        lose(A);
        serials.set(A, '');
        await connect({ address: A, label: 'new' });
        await sight(A, '');
        expect(await labels()).toEqual({ [A]: 'new' });
    });

    for (const hit of [SERIAL, undefined]) {
        for (const again of [false, true]) {
            it(`named twice before it says who it is: the last name is its own, the address keeps its earlier one (${hit ? 'a hit' : 'no hit'}${again ? ', a second empty answer' : ''})`, async () => {
                setup();
                await sight(A, '');
                await put(A, 'container');
                lose(A);
                serials.set(A, NO_ANSWER);
                await connect({ address: A, label: 'one' });
                const device = await sight(A, NO_ANSWER);
                await connect({ address: A, label: 'two', ...(hit ? { serial: hit } : {}) });
                if (again) {
                    device.setState('offline');
                    device.setState('device');
                    await waitFor(async () => expect(await device.whenSighted(10)).toBe(true));
                }
                device.setState('offline');
                serials.set(A, SERIAL);
                device.setState('device');
                await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
                await settle();
                expect(await labels()).toEqual({ [A]: 'container', [SERIAL]: 'two' });
            });
        }
    }

    for (const [first, last] of [
        [A, B],
        [B, A],
    ] as const) {
        it(`one hit's serial advertised at two addresses, ${first} answering first`, async () => {
            setupOther();
            await connect({ address: A, serial: OTHER, label: 'one' });
            await connect({ address: B, serial: OTHER, label: 'two' });

            await sight(first, first === A ? SERIAL : 'THIRD0SERIAL');
            expect(nameOf(OTHER)).toBe(last === B ? 'two' : 'one');
            await sight(last, last === A ? SERIAL : 'THIRD0SERIAL');

            expect(await labels()).toEqual({ [OTHER]: 'other', [SERIAL]: 'one', THIRD0SERIAL: 'two' });
        });
    }

    describe('one device at two addresses, named twice before either answers', () => {
        const C = '10.0.0.7:5555';

        async function namedTwice(where: 'host' | 'container' = 'container'): Promise<void> {
            setup(where);
            Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'original');
            await connect({ address: A, serial: SERIAL, label: 'one' });
            await connect({ address: B, serial: SERIAL, label: 'two' });
        }

        for (const order of [
            [A, B],
            [B, A],
        ]) {
            it(`the name typed last stays, whichever address answers first (${order.join(', ')})`, async () => {
                await namedTwice('host');
                for (const address of order) {
                    await sight(address, SERIAL);
                    expect(nameOf(SERIAL)).toBe('two');
                }
                expect(await labels()).toEqual({ [SERIAL]: 'two', [MAC]: 'two' });
            });
        }

        it('the later address is another device: the confirmed name comes back', async () => {
            await namedTwice();
            await sight(A, SERIAL);
            await sight(B, OTHER);
            expect(await labels()).toEqual({ [SERIAL]: 'one', [OTHER]: 'two' });
        });

        it('the later address never answers: the confirmed name comes back, under the MAC too (host)', async () => {
            setup('host');
            await connect({ address: A, serial: SERIAL, label: 'one' });
            await sight(A, SERIAL);
            await connect({ address: B, serial: SERIAL, label: 'two' });
            expect(await labels()).toEqual({ [SERIAL]: 'two', [MAC]: 'two' });
            live.set(B, new Device(B, 'unauthorized'));
            lose(B);
            expect(await labels()).toEqual({ [SERIAL]: 'one', [MAC]: 'one' });
        });

        for (const order of [
            [A, B],
            [B, A],
        ]) {
            it(`neither answers: nothing is left under the serial or the MAC (${order.join(', ')} lost)`, async () => {
                setup('host');
                await connect({ address: A, serial: SERIAL, label: 'one' });
                await connect({ address: B, serial: SERIAL, label: 'two' });
                for (const address of order) {
                    live.set(address, new Device(address, 'unauthorized'));
                    lose(address);
                }
                expect(await labels()).toEqual({});
            });
        }

        it('a name cleared before the first answer is not left under the MAC by the second address (host)', async () => {
            await namedTwice('host');
            await put(SERIAL, '');
            await sight(A, SERIAL);
            live.set(B, new Device(B, 'unauthorized'));
            lose(B);
            expect(await labels()).toEqual({});
        });

        it('the earlier address is another device: the later name stays once confirmed', async () => {
            await namedTwice();
            await sight(B, SERIAL);
            await sight(A, OTHER);
            expect(await labels()).toEqual({ [SERIAL]: 'two', [OTHER]: 'one' });
        });

        it('three addresses: the middle one confirms, then the last is another device', async () => {
            await namedTwice();
            await connect({ address: C, serial: SERIAL, label: 'three' });
            await sight(B, SERIAL);
            expect(nameOf(SERIAL)).toBe('three');
            await sight(C, OTHER);
            expect(nameOf(SERIAL)).toBe('two');
            await sight(A, SERIAL);
            expect(nameOf(SERIAL)).toBe('two');
        });

        for (const renamed of ['renamed', 'one', 'two', '']) {
            for (const second of [SERIAL, OTHER]) {
                it(`a rename after the first answer stays (${renamed || 'cleared'}; then ${second} answers)`, async () => {
                    await namedTwice();
                    await sight(A, SERIAL);
                    expect((await put(SERIAL, renamed)).getStatus()).toBe(200);
                    await sight(B, second);
                    expect(nameOf(SERIAL)).toBe(renamed || undefined);
                });
            }
        }

        it('each user has their own last name', async () => {
            await namedTwice();
            const db = Config.getInstance().db;
            const second = db.users.create({ username: 'second', role: 'user', passwordHash: null }).id;
            db.devices.setLabel(second, SERIAL, 'theirs');
            currentUser.id = second;
            await connect({ address: B, serial: SERIAL, label: 'their one' });
            await connect({ address: A, serial: SERIAL, label: 'their two' });

            await sight(A, SERIAL);
            expect([nameOf(SERIAL), nameOf(SERIAL, second)]).toEqual(['two', 'their two']);
            await sight(B, OTHER);
            expect([nameOf(SERIAL), nameOf(SERIAL, second)]).toEqual(['one', 'their two']);
        });

        it('a name typed earlier without a scan hit does not end the wait of the later one', async () => {
            setup();
            await connect({ address: A, label: 'one' });
            await connect({ address: B, serial: SERIAL, label: 'two' });

            await sight(A, SERIAL);
            expect(nameOf(SERIAL)).toBe('two');
            await sight(B, OTHER);

            expect(await labels()).toEqual({ [SERIAL]: 'one', [OTHER]: 'two' });
        });

        for (const hit of [undefined, SERIAL]) {
            it(`nor replaces it once that is confirmed (the later one from ${hit ? 'a hit' : 'no hit'})`, async () => {
                setup('host');
                await connect({ address: A, label: 'one' });
                await connect({ address: B, label: 'two', ...(hit ? { serial: hit } : {}) });

                await sight(B, SERIAL);
                await sight(A, SERIAL);

                expect(await labels()).toEqual({ [SERIAL]: 'two', [MAC]: 'two' });
            });
        }

        for (const renamed of ['renamed', '']) {
            it(`nor undoes a rename made after it was typed (${renamed || 'cleared'})`, async () => {
                setup();
                await sight(SERIAL, SERIAL);
                await put(SERIAL, 'original');
                await connect({ address: A, label: 'one' });
                await put(SERIAL, renamed);

                await sight(A, SERIAL);

                expect(nameOf(SERIAL)).toBe(renamed || undefined);
            });
        }

        it('nor does one whose serial lookup is slow', async () => {
            setup('host');
            serials.set(A, SERIAL);
            let release: () => void = () => undefined;
            const gate = new Promise<void>((r) => (release = r));
            resolveMac.mockImplementationOnce(async () => {
                await gate;
                return MAC;
            });
            const first = connect({ address: A, label: 'one' });
            await waitFor(() => expect(resolveMac).toHaveBeenCalled());
            await connect({ address: B, serial: SERIAL, label: 'two' });
            release();
            await first;
            expect(nameOf(SERIAL)).toBe('two');

            await sight(B, SERIAL);

            expect(nameOf(SERIAL)).toBe('two');
        });
    });

    it('each user gets their own name back', async () => {
        setupOther();
        const db = Config.getInstance().db;
        const second = db.users.create({ username: 'second', role: 'user', passwordHash: null }).id;
        db.devices.setLabel(second, OTHER, 'theirs');
        await waiting('one');
        currentUser.id = second;
        await connect({ address: A, serial: OTHER, label: 'first try' });
        await connect({ address: A, serial: 'THIRD0SERIAL', label: 'two' });
        expect(nameOf('THIRD0SERIAL', second)).toBe('two');

        await sight(A, SERIAL);

        expect(nameOf(OTHER)).toBe('other');
        expect(nameOf(OTHER, second)).toBe('theirs');
        expect(nameOf(SERIAL)).toBe('one');
        expect(nameOf(SERIAL, second)).toBe('two');
    });

    it('a name from a connect that failed is not given to another device that answers there', async () => {
        setupOther();
        Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'phone');
        await connectFails({ address: A, serial: OTHER, label: 'one' });

        await sight(A, SERIAL);

        expect(await labels()).toEqual({ [OTHER]: 'other', [SERIAL]: 'phone' });
    });

    it('a device that confirms its serial keeps the name, also after more than ten minutes', async () => {
        setup();
        await connect({ address: A, serial: SERIAL, label: 'typed' });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 11 * 60 * 1000);

        await sight(A, SERIAL);

        expect(await labels()).toEqual({ [SERIAL]: 'typed' });
    });

    it('a name cleared before the first read is not left under the MAC (host)', async () => {
        setup('host');
        await sight(SERIAL, SERIAL);
        await connect({ address: A, serial: SERIAL, label: 'typed' });
        await put(SERIAL, '');

        await sight(A, SERIAL);

        expect(await labels()).toEqual({});
        expect(rescan(B, MAC)).toBe('');
    });
});

describe('settings and names never move to a different device', () => {
    it('a device with a serial, of the same model, at a named address takes neither', async () => {
        setup();
        await sight(A, '');
        await put(A, 'container');
        await patchSettings(A, { video: { fit: true } });
        lose(A);

        serials.set(A, SERIAL);
        await connect({ address: A });
        await sight(A, SERIAL);

        expect(settingsUnder(SERIAL)).toEqual({});
        expect(settingsUnder(A)).toEqual({ video: { fit: true } });
        expect(await labels()).toEqual({ [A]: 'container' });
        expect(rescan(A)).toBe('');
    });

    it('nor when it takes over within ten minutes with adb never dropping the address', async () => {
        setup();
        serials.set(A, '');
        await connect({ address: A, label: 'container' });
        const device = await sight(A, '');
        await patchSettings(A, { video: { fit: true } });

        device.setState('offline');
        serials.set(A, SERIAL);
        device.setState('device');
        await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
        await settle();

        expect(await labels()).toEqual({ [A]: 'container' });
        expect(settingsUnder(SERIAL)).toEqual({});
    });

    for (const where of ['host', 'container'] as const) {
        it(`a name typed at connect replaces the saved one of the first device that answers (${where})`, async () => {
            setup(where);
            Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'phone');
            await connect({ address: A, label: 'typed' });
            await sight(A, SERIAL);

            expect((await labels())[SERIAL]).toBe('typed');
            expect(rescan(B, where === 'host' ? MAC : null)).toBe(where === 'host' ? 'typed' : '');
        });
    }

    it('an empty answer identifies nobody, so the first real one still takes the typed name', async () => {
        setup();
        Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'phone');
        await connect({ address: A, label: 'typed' });
        const device = await sight(A, NO_ANSWER);

        device.setState('offline');
        serials.set(A, SERIAL);
        device.setState('device');

        await waitFor(async () => expect(await labels()).toEqual({ [SERIAL]: 'typed' }));
    });

    for (const label of [undefined, 'typed']) {
        for (const hit of [SERIAL, undefined]) {
            it(`an address a serial-less device was named by keeps that name when a phone there is slow (${label ?? 'no name typed'}, ${hit ? 'a hit' : 'no hit'})`, async () => {
                setup();
                await sight(A, '');
                await put(A, 'container');
                lose(A);
                Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'phone');

                serials.set(A, NO_ANSWER);
                await connect({ address: A, ...(hit ? { serial: hit } : {}), ...(label ? { label } : {}) });
                const device = await sight(A, NO_ANSWER);
                expect(await labels()).toEqual({ [A]: label ?? 'container', [SERIAL]: 'phone' });
                device.setState('offline');
                serials.set(A, SERIAL);
                device.setState('device');
                await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
                await settle();

                expect(await labels()).toEqual({ [A]: 'container', [SERIAL]: label ?? 'phone' });
            });
        }
    }

    for (const first of ['', 'OTHER0SERIAL']) {
        it(`a device that answers second keeps its saved name (${first || 'the first had no serial'})`, async () => {
            setup();
            Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, SERIAL, 'phone');
            await connect({ address: A, label: 'typed' });
            const device = await sight(A, first);

            device.setState('offline');
            serials.set(A, SERIAL);
            device.setState('device');
            await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
            await settle();

            expect(await labels()).toEqual({ [first || A]: 'typed', [SERIAL]: 'phone' });
        });
    }

    it('a rename made after an mDNS connect is not undone when the device confirms its serial', async () => {
        setup();
        await sight(SERIAL, SERIAL);
        await connect({ address: A, serial: SERIAL, label: 'typed' });
        await put(SERIAL, 'renamed over USB');

        await sight(A, SERIAL);

        expect(await labels()).toEqual({ [SERIAL]: 'renamed over USB' });
    });

    it('settings from before M11 still follow a device whose serial was only read late', async () => {
        setup();
        const db = Config.getInstance().db;
        db.devices.upsertDevice({ serial: A, model: 'redroid12', lastSeenAt: 1 });
        db.devices.setDeviceSetting(IMPLICIT_ADMIN_ID, A, 'video', { fit: true });
        const device = await sight(A, NO_ANSWER);
        await put(A, 'typed');

        device.setState('offline');
        serials.set(A, SERIAL);
        device.setState('device');

        await waitFor(() => expect(settingsUnder(SERIAL)).toEqual({ video: { fit: true } }));
        expect(settingsUnder(A)).toEqual({});
    });
});

describe('the card is told whether the device was read', () => {
    it('set by a read, also one that changes nothing else, and cleared when the transport stops', async () => {
        setup();
        const device = await sight(A, '');
        expect(device.descriptor['properties.read']).toBe(true);

        device.setState('offline');
        expect(device.descriptor['properties.read']).toBe(false);

        const sent: (boolean | undefined)[] = [];
        device.on('update', (d) => sent.push(d.descriptor['properties.read']));
        device.setState('device');
        await waitFor(() => expect(sent.at(-1)).toBe(true));
    });
});

describe('PUT /api/devices/labels', () => {
    it('renames a known USB phone while it is offline', async () => {
        setup();
        const device = await sight(SERIAL, SERIAL);
        device.setState('offline');

        expect((await put(SERIAL, 'phone')).getStatus()).toBe(200);
        expect(await labels()).toEqual({ [SERIAL]: 'phone' });
    });

    it('still refuses an address that is offline, since nobody knows which device it is', async () => {
        setup();
        Config.getInstance().db.devices.upsertDevice({ serial: A, model: 'redroid12', lastSeenAt: 1 });
        (await sight(A, '')).setState('offline');

        expect((await put(A, 'one')).getStatus()).toBe(503);
    });

    it('names two devices with one placeholder serial apart, by their addresses', async () => {
        setup();
        await sight(A, PLACEHOLDER);
        await sight(B, PLACEHOLDER);

        expect((await put(A, 'one')).getStatus()).toBe(200);
        expect((await put(B, 'two')).getStatus()).toBe(200);

        expect(await labels()).toEqual({ [A]: 'one', [B]: 'two' });
    });

    it('refuses a placeholder serial, which would name every device that reports it', async () => {
        setup();
        await sight(A, PLACEHOLDER);

        expect((await put(PLACEHOLDER, 'one')).getStatus()).toBe(400);
        expect(await labels()).toEqual({});
    });

    it('still names a USB device whose adb transport is the placeholder itself', async () => {
        setup();
        await sight(PLACEHOLDER, PLACEHOLDER);

        expect((await put(PLACEHOLDER, 'usb box')).getStatus()).toBe(200);
        expect(await labels()).toEqual({ [PLACEHOLDER]: 'usb box' });
    });
});

describe('a rescan offers the name the card has', () => {
    it('not the name of the device that had the address before', async () => {
        setup();
        await sight(A, SERIAL);
        await put(SERIAL, 'phone');
        lose(A);

        await sight(A, '');
        await put(A, 'container');
        lose(A);

        expect(rescan(A)).toBe('container');
    });

    for (const serial of KEYLESS) {
        it(`nor when nobody named the new one, which also writes no row (${serial || 'no serial'})`, async () => {
            setup();
            await sight(A, SERIAL);
            await put(SERIAL, 'phone');
            lose(A);

            serials.set(A, serial);
            await connect({ address: A });
            await sight(A, serial);
            lose(A);

            expect(rescan(A)).toBe('');
            expect(
                Config.getInstance()
                    .db.devices.listDevices()
                    .map((d) => d.serial),
            ).toEqual([SERIAL]);
        });
    }

    it('not a MAC copy an earlier version left, also after the name is cleared', async () => {
        setup();
        Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, MAC, 'old copy');
        await sight(A, '');
        await put(A, 'container');
        expect(rescan(A, MAC)).toBe('container');

        await put(A, '');
        expect(rescan(A, MAC)).toBe('');
    });

    it('for a device connected by hostname, at the address it answers on', async () => {
        setup();
        dnsLookup.mockResolvedValue({ address: '10.0.0.5', family: 4 });
        await sight('redroid-1:5555', '');
        await put('redroid-1:5555', 'one');

        await waitFor(() => expect(rescan(A)).toBe('one'));
    });

    it("not a former device's address name for a device known by its own serial", async () => {
        setup();
        await sight(A, '');
        await put(A, 'container');
        lose(A);
        await sight(A, SERIAL);

        expect(rescan(A)).toBe('');
    });

    it('not a name an earlier version filed under a placeholder serial', async () => {
        setup();
        const db = Config.getInstance().db;
        db.devices.setLabel(IMPLICIT_ADMIN_ID, PLACEHOLDER, 'shared');
        db.devices.claimAddress(PLACEHOLDER, A, 1);

        expect(rescan(A)).toBe('');
        expect(rescan(B, null, PLACEHOLDER)).toBe('');
    });

    it('through POST /api/devices/scan too', async () => {
        setup();
        const db = Config.getInstance().db;
        db.devices.setLabel(IMPLICIT_ADMIN_ID, PLACEHOLDER, 'shared');
        db.devices.setLabel(IMPLICIT_ADMIN_ID, B, 'two');
        vi.spyOn(AdbClient.prototype, 'devices').mockResolvedValue([]);
        const service = (address: string) => ({
            name: `adb-${PLACEHOLDER}`,
            service: '_adb._tcp',
            address,
            port: 5555,
        });
        vi.spyOn(AdbClient.prototype, 'mdnsServices').mockResolvedValue([
            service('10.0.0.5'),
            service('10.0.0.6'),
        ] as Awaited<ReturnType<AdbClient['mdnsServices']>>);

        const r = makeReqRes('POST', '/api/devices/scan');
        await new DeviceDiscoveryApi().handle(r.req, r.res);

        expect((r.getJson() as { label: string }[]).map((h) => h.label)).toEqual(['', 'two']);
    });

    describe('POST /api/devices/scan', () => {
        async function scan(serial: string): Promise<Record<string, unknown>[]> {
            vi.spyOn(AdbClient.prototype, 'devices').mockResolvedValue([]);
            vi.spyOn(AdbClient.prototype, 'mdnsServices').mockResolvedValue([
                { name: `adb-${serial}`, service: '_adb._tcp', address: '10.0.0.5', port: 5555 },
            ] as Awaited<ReturnType<AdbClient['mdnsServices']>>);
            const r = makeReqRes('POST', '/api/devices/scan');
            await new DeviceDiscoveryApi().handle(r.req, r.res);
            expect(r.getStatus()).toBe(200);
            return r.getJson() as Record<string, unknown>[];
        }
        const rows = () =>
            Config.getInstance()
                .db.devices.listDevices()
                .map((d) => d.serial);

        for (const hint of [...ADVERTISED, PLACEHOLDER, 'EMULATOR37X1X11X0']) {
            it(`names a serial-less device, records no made-up serial and leaves its address alone (${hint})`, async () => {
                setup();
                await sight(A, '');
                await put(A, 'container');
                lose(A);

                for (let i = 0; i < 2; i++) {
                    expect(await scan(hint)).toEqual([
                        {
                            name: `adb-${hint}`,
                            service: '_adb._tcp',
                            address: '10.0.0.5',
                            port: 5555,
                            serial: hint,
                            label: 'container',
                            model: 'redroid12',
                        },
                    ]);
                }

                expect(rows()).toEqual([`transport:${A}`]);
                expect(rescan(A, null, hint)).toBe('container');
            });
        }

        it('a serial on record that is advertised there does not hide the serial-less device', async () => {
            setup();
            await sight(SERIAL, SERIAL);
            await sight(A, '');
            await put(A, 'container');
            lose(A);

            await scan(SERIAL);

            expect(rescan(A)).toBe('container');
        });

        it('still records where a known device is, with its name and model', async () => {
            setup();
            await sight(SERIAL, SERIAL);
            await put(SERIAL, 'phone');

            expect(await scan(SERIAL)).toMatchObject([{ serial: SERIAL, label: 'phone', model: 'redroid12' }]);

            expect(Config.getInstance().db.devices.getDevice(SERIAL)?.address).toBe(A);
        });
    });
});
