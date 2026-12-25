// @vitest-environment jsdom

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue 1003, the final review: names typed when connecting, driven through the
// real connect window, the connect route, the real device tracker and the store.
// Only adb is a stand-in.
const { resolveMac } = vi.hoisted(() => ({ resolveMac: vi.fn(async (_ip: string): Promise<string | null> => null) }));
vi.mock('../network/MacResolver', () => ({ resolveMac }));
/** Who the requests come from; unset, the real resolver answers (the implicit admin). */
const currentUser = vi.hoisted(() => ({ id: undefined as number | undefined }));
vi.mock('../auth/currentUser', async (original) => {
    const real = await original<typeof import('../auth/currentUser')>();
    return { ...real, resolveUserId: (req: never) => currentUser.id ?? real.resolveUserId(req) };
});

import { NetworkDiscoveryPanel } from '../../app/client/NetworkDiscoveryPanel';
import { waitFor } from '../../testSupport/waitFor';
import { AdbClient } from '../AdbClient';
import { DeviceDiscoveryApi } from '../api/DeviceDiscoveryApi';
import { _resetPendingLabelsForTest, serialReadOn } from '../api/pendingLabels';
import { SettingsApi } from '../api/SettingsApi';
import { Config } from '../Config';
import { IMPLICIT_ADMIN_ID } from '../db/constants';
import { EnvName } from '../EnvName';
import { ControlCenter } from '../goog-device/services/ControlCenter';
import { Logger } from '../Logger';
import { resolveHitIdentity } from '../network/scanIdentity';
import { makeReqRes } from './helpers/httpMock';

const SERIAL = 'R5CN30ABCDE';
const OTHER = 'OTHER0SERIAL';
const MAC = 'aa:bb:cc:dd:ee:ff';
/** A wireless-debugging port, as an mDNS hit carries it. */
const A = '10.0.0.5:37123';
const B = '10.0.0.6:5555';
/** The transport adb opens by itself for a device it hears over mDNS. */
const AUTO = `adb-${SERIAL}-bo0E0q._adb-tls-connect._tcp`;

const dirs: string[] = [];
const saved = {
    CONFIG: process.env[EnvName.CONFIG_PATH],
    DEPS: process.env['DEPS_PATH'],
    DOCKER: process.env['WS_SCRCPY_DOCKER'],
};
/** What `getprop` answers per transport. */
const serials = new Map<string, string>();
let adbList: { serial: string; state: string }[] = [];
let center: ControlCenter;

function setup(where: 'host' | 'container' = 'container'): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-namesconnect-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ webPort: 8000 }));
    process.env[EnvName.CONFIG_PATH] = path.join(dir, 'config.json');
    process.env['DEPS_PATH'] = path.join(dir, 'deps');
    if (where === 'container') process.env['WS_SCRCPY_DOCKER'] = '1';
    else delete process.env['WS_SCRCPY_DOCKER'];
    Config._resetForTest();
    vi.spyOn(AdbClient.prototype, 'connect').mockImplementation(async (a: string) => `connected to ${a}`);
    vi.spyOn(AdbClient.prototype, 'disconnect').mockImplementation(async (a: string) => `disconnected ${a}`);
    vi.spyOn(AdbClient.prototype, 'devices').mockImplementation(async () => adbList);
    vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(async (udid: string, cmd: string) => {
        if (cmd === 'getprop ro.serialno') return serials.get(udid) ?? '';
        if (cmd.startsWith('ip -4')) return '34: wlan0    inet 10.0.0.5/24 brd 10.0.0.255 scope global wlan0\n';
        return '';
    });
    vi.spyOn(AdbClient.prototype, 'getProperties').mockImplementation(async (udid: string) => ({
        'ro.serialno': serials.get(udid) ?? '',
        'ro.product.model': 'Pixel 10a',
    }));
    center = new (ControlCenter as unknown as new () => ControlCenter)();
    vi.spyOn(ControlCenter, 'hasInstance').mockReturnValue(true);
    vi.spyOn(ControlCenter, 'getInstance').mockReturnValue(center);
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resolveMac.mockReset();
    resolveMac.mockResolvedValue(null);
    serials.clear();
    adbList = [];
    currentUser.id = undefined;
    document.body.innerHTML = '';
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
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

async function poll(): Promise<void> {
    await (center as unknown as { pollDevices(): Promise<void> }).pollDevices();
    await settle();
}

const unplug = (udid: string): void => {
    adbList = adbList.filter((d) => d.serial !== udid);
};
const plug = (udid: string, serial: string): void => {
    unplug(udid);
    serials.set(udid, serial);
    adbList = [...adbList, { serial: udid, state: 'device' }];
};

async function send(method: string, url: string, body: unknown): Promise<{ status: number; json: unknown }> {
    const r = makeReqRes(method, url, body);
    await new DeviceDiscoveryApi().handle(r.req, r.res);
    await settle();
    return { status: r.getStatus(), json: r.getJson() };
}
const connect = async (body: { address: string; serial?: string; label?: string }): Promise<number> =>
    (await send('POST', '/api/devices/connect', body)).status;
const disconnect = async (address: string): Promise<void> => {
    expect((await send('POST', '/api/devices/disconnect', { address })).status).toBe(200);
};
const rename = async (serial: string, label: string): Promise<void> => {
    expect((await send('PUT', '/api/devices/labels', { serial, label })).status).toBe(200);
};

async function connectFails(body: { address: string; serial?: string; label?: string }): Promise<void> {
    vi.spyOn(AdbClient.prototype, 'connect').mockResolvedValueOnce(`failed to connect to ${body.address}`);
    expect(await connect(body)).toBe(500);
}

const nameOf = (serial: string, user = IMPLICIT_ADMIN_ID) => Config.getInstance().db.devices.getLabel(user, serial);
const saveName = (serial: string, label: string): void =>
    Config.getInstance().db.devices.setLabel(IMPLICIT_ADMIN_ID, serial, label);

function elevenMinutesLater(): void {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
}

/** More than ten minutes pass, and the user connects something else with a name. */
async function elevenMinutes(): Promise<void> {
    elevenMinutesLater();
    expect(await connect({ address: B, label: 'tv' })).toBe(200);
}

/** Every write of a name fails, as on a read-only or full disk. */
function storeRefusesNames(): { restore(): void } {
    const spy = vi.spyOn(Config.getInstance().db.devices, 'setLabel').mockImplementation(() => {
        throw new Error('attempt to write a readonly database');
    });
    return { restore: () => spy.mockRestore() };
}

describe('a failed connect from a hit, and the phone it advertised is read on another connection', () => {
    for (const [how, udid] of [
        ['adb connects it by itself over mDNS', AUTO],
        ['the user plugs it in over USB', SERIAL],
        ['the user adds it by hand at its new port, with no name', '10.0.0.5:41234'],
    ] as const) {
        it(`afterwards: ${how}`, async () => {
            setup();
            saveName(SERIAL, 'old');
            await connectFails({ address: A, serial: SERIAL, label: 'typed' });
            plug(udid, SERIAL);
            if (udid.includes(':')) expect(await connect({ address: udid })).toBe(200);
            await poll();
            await waitFor(() => expect(center.getDevice(udid)?.descriptor['ro.serialno']).toBe(SERIAL));
            expect(nameOf(SERIAL)).toBe('typed');
            await elevenMinutes();
            expect(nameOf(SERIAL)).toBe('typed');
        });
    }

    async function onUsb(serial: string): Promise<void> {
        plug(serial, serial);
        await poll();
        await waitFor(() => expect(serialReadOn(serial)).toBe(serial));
    }

    it('already before: it is on USB when the connect fails', async () => {
        setup();
        saveName(SERIAL, 'old');
        await onUsb(SERIAL);
        await connectFails({ address: A, serial: SERIAL, label: 'typed' });
        expect(nameOf(SERIAL)).toBe('typed');
        await elevenMinutes();
        expect(nameOf(SERIAL)).toBe('typed');
    });

    it('another phone is read instead: the advertised one still gets its own name back', async () => {
        setup();
        saveName(OTHER, 'other');
        await onUsb(SERIAL);
        await connectFails({ address: A, serial: OTHER, label: 'typed' });
        plug('10.0.0.7:5555', 'THIRD0SERIAL');
        await poll();
        await waitFor(() => expect(serialReadOn('10.0.0.7:5555')).toBe('THIRD0SERIAL'));
        // Its read says nothing about the name, which goes on waiting.
        expect(nameOf(OTHER)).toBe('typed');
        await elevenMinutes();
        expect([nameOf(OTHER), nameOf(SERIAL), nameOf('THIRD0SERIAL')]).toEqual(['other', undefined, undefined]);
    });

    it('it is read elsewhere, then another phone answers at the address: each has the right name', async () => {
        setup();
        saveName(SERIAL, 'own');
        await connectFails({ address: A, serial: OTHER, label: 'typed' });
        await onUsb(OTHER);
        plug(A, SERIAL);
        await poll();
        await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
        await elevenMinutes();
        expect([nameOf(OTHER), nameOf(SERIAL)]).toEqual(['typed', 'own']);
    });

    it('two users: each keeps the name they typed, and a rename since stays', async () => {
        setup();
        const db = Config.getInstance().db;
        const second = db.users.create({ username: 'second', role: 'user', passwordHash: null }).id;
        await connectFails({ address: A, serial: SERIAL, label: 'mine' });
        currentUser.id = second;
        await connectFails({ address: A, serial: SERIAL, label: 'theirs' });
        await rename(SERIAL, 'theirs, renamed');
        await onUsb(SERIAL);
        currentUser.id = undefined;
        await elevenMinutes();
        expect([nameOf(SERIAL), nameOf(SERIAL, second)]).toEqual(['mine', 'theirs, renamed']);
    });

    for (const serial of ['0123456789ABCDEF', 'unidentified', 'EMULATOR37X1X11X0']) {
        it(`a serial many devices share confirms nothing (${serial})`, async () => {
            setup();
            await connectFails({ address: A, serial, label: 'typed' });
            plug(B, serial);
            await poll();
            await waitFor(() => expect(center.getDevice(B)?.descriptor['properties.read']).toBe(true));
            await elevenMinutes();
            expect(nameOf(serial)).toBeUndefined();
        });
    }

    it('nobody is read and the phone refused the authorization and left: the name goes', async () => {
        setup();
        saveName(SERIAL, 'old');
        adbList = [{ serial: A, state: 'unauthorized' }];
        await connectFails({ address: A, serial: SERIAL, label: 'typed' });
        await poll();
        expect(nameOf(SERIAL)).toBe('typed');
        unplug(A);
        await poll();
        expect(nameOf(SERIAL)).toBe('old');
    });
});

describe('a failed connect from a hit, connected again from it eleven minutes later with the box untouched', () => {
    const NEW_PORT = '10.0.0.5:41234';

    /** The first try, with the typed name; then the time passes. */
    async function failedLongAgo(advertised: string, old?: string): Promise<void> {
        setup();
        if (old) saveName(advertised, old);
        await connectFails({ address: A, serial: advertised, label: 'typed' });
        expect(nameOf(advertised)).toBe('typed');
        elevenMinutesLater();
    }

    /** The second try: the card sends no name, since the offered one was not touched. */
    async function connectUntouched(address: string, advertised: string, answers: string): Promise<void> {
        plug(address, answers);
        expect(await connect({ address, serial: advertised })).toBe(200);
        await poll();
        await waitFor(() => expect(serialReadOn(address)).toBe(answers));
    }

    for (const [port, address] of [
        ['the same port', A],
        ['a new port', NEW_PORT],
    ] as const) {
        for (const old of ['old', undefined]) {
            it(`${port}, ${old ? 'over an old name' : 'no name before'}: the typed name stays`, async () => {
                await failedLongAgo(SERIAL, old);
                await connectUntouched(address, SERIAL, SERIAL);
                expect(nameOf(SERIAL)).toBe('typed');
                await connect({ address: B, label: 'tv' });
                expect(nameOf(SERIAL)).toBe('typed');
            });
        }
    }

    it('another device answers at the same port: it gets no name, and the old one is back', async () => {
        await failedLongAgo(OTHER, 'old');
        await connectUntouched(A, OTHER, SERIAL);
        expect([nameOf(OTHER), nameOf(SERIAL)]).toEqual(['old', undefined]);
    });

    it('another device answers at a new port: it gets no name, and the old one is back with the next named connect', async () => {
        await failedLongAgo(OTHER, 'old');
        await connectUntouched(NEW_PORT, OTHER, SERIAL);
        expect(nameOf(SERIAL)).toBeUndefined();
        await connect({ address: B, label: 'tv' });
        expect([nameOf(OTHER), nameOf(SERIAL)]).toEqual(['old', undefined]);
    });

    describe('a second name was typed on its hit at a new port, and that connect failed too', () => {
        async function secondFailed(advertised: string): Promise<void> {
            await failedLongAgo(advertised, 'old');
            await connectFails({ address: NEW_PORT, serial: advertised, label: 'second' });
            expect(nameOf(advertised)).toBe('second');
        }

        it('the box is cleared and the connect works: the old name is back, not the first typed one', async () => {
            await secondFailed(SERIAL);
            plug(NEW_PORT, SERIAL);
            expect(await connect({ address: NEW_PORT, serial: SERIAL, label: '' })).toBe(200);
            await poll();
            await waitFor(() => expect(serialReadOn(NEW_PORT)).toBe(SERIAL));
            expect(nameOf(SERIAL)).toBe('old');
        });

        it('another device answers there: it gets no name, and the old one is back', async () => {
            await secondFailed(OTHER);
            plug(NEW_PORT, SERIAL);
            await poll();
            await waitFor(() => expect(serialReadOn(NEW_PORT)).toBe(SERIAL));
            expect([nameOf(OTHER), nameOf(SERIAL)]).toEqual(['old', undefined]);
        });
    });

    it('a hit of another device ends the wait', async () => {
        await failedLongAgo(OTHER, 'old');
        await connectUntouched(B, SERIAL, SERIAL);
        expect([nameOf(OTHER), nameOf(SERIAL)]).toEqual(['old', undefined]);
    });

    it("another user's connect from the same hit ends the wait", async () => {
        await failedLongAgo(SERIAL, 'old');
        const db = Config.getInstance().db;
        const second = db.users.create({ username: 'second', role: 'user', passwordHash: null }).id;
        currentUser.id = second;
        await connectUntouched(A, SERIAL, SERIAL);
        expect([nameOf(SERIAL), nameOf(SERIAL, second)]).toEqual(['old', undefined]);
    });
});

describe('disconnected and connected again from the hit between two polls of the tracker', () => {
    async function again(hit: string = SERIAL): Promise<void> {
        setup();
        plug(A, SERIAL);
        await poll();
        await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
        await disconnect(A);
        // adb lists it as `device` again at the next poll, so the tracker sees no change.
        expect(await connect({ address: A, serial: hit, label: 'typed' })).toBe(200);
        await poll();
        await poll();
    }

    it('the name typed there stays after ten minutes', async () => {
        await again();
        expect(nameOf(SERIAL)).toBe('typed');
        await elevenMinutes();
        expect(nameOf(SERIAL)).toBe('typed');
    });

    it('the name typed there stays when the user disconnects it later', async () => {
        await again();
        await disconnect(A);
        expect(nameOf(SERIAL)).toBe('typed');
    });

    it('the name typed there stays when the phone leaves the Wi-Fi', async () => {
        await again();
        unplug(A);
        await poll();
        expect(nameOf(SERIAL)).toBe('typed');
    });

    it('settings asked for by transport are filed under the serial', async () => {
        await again();
        const r = makeReqRes('PATCH', `/api/settings/device?udid=${encodeURIComponent(A)}`, { video: { fit: true } });
        await new SettingsApi().handle(r.req, r.res);
        expect(Config.getInstance().db.devices.getDeviceSettings(IMPLICIT_ADMIN_ID, SERIAL)).toEqual({
            video: { fit: true },
        });
    });

    it('a hit that advertises another serial is not confirmed by it', async () => {
        await again(OTHER);
        await disconnect(A);
        expect(nameOf(OTHER)).toBeUndefined();
    });
});

it('a phone that gave its serial to the connect is named, also if the user disconnects during the MAC lookup', async () => {
    setup('host');
    serials.set(B, SERIAL);
    resolveMac.mockImplementationOnce(async () => {
        await disconnect(B);
        return null;
    });
    expect(await connect({ address: B, label: 'typed' })).toBe(200);
    expect(resolveMac).toHaveBeenCalled();
    expect(nameOf(SERIAL)).toBe('typed');
});

describe('the connect window', () => {
    const C = '10.0.0.9:5555';
    interface Hit {
        address: string;
        serial: string;
        name: string;
        label: string;
    }
    interface PanelInternals {
        renderHit(hit: Hit, grid: HTMLElement): void;
    }

    /** What the scan offers for a hit, wired as `index.ts` wires the scanner. */
    function offered(address: string, hitSerial: string, mac: string | null = null): string {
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

    /** The panel, with its requests answered by the real route. */
    function panel() {
        const sent: Record<string, unknown>[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
                sent.push(body);
                const { status, json } = await send(String(init?.method), url, body);
                return new Response(JSON.stringify(json), { status });
            }),
        );
        const view = new NetworkDiscoveryPanel();
        document.body.appendChild(view.getElement());
        const grid = document.createElement('div');
        document.body.appendChild(grid);
        const button = (within: Element) => within.querySelector<HTMLButtonElement>('.discovery-connect-btn')!;
        return {
            sent,
            /** The card the scan shows for this hit, with the name the server offers. */
            card(address: string, serial = address, mac: string | null = null) {
                const label = offered(address, serial, mac);
                (view as unknown as PanelInternals).renderHit({ address, serial, name: 'x', label }, grid);
                const el = grid.lastElementChild as HTMLElement;
                const input = el.querySelector<HTMLInputElement>('.discovery-name-input')!;
                return {
                    el,
                    input,
                    result: () => el.querySelector('.discovery-card-result')!,
                    async connect() {
                        const before = sent.length;
                        await waitFor(() => expect(button(el).disabled).toBe(false));
                        button(el).click();
                        await waitFor(() => expect(sent.length).toBe(before + 1));
                        await settle();
                    },
                };
            },
            form() {
                const el = view.getElement().querySelector<HTMLElement>('.discovery-manual-form')!;
                const field = (name: string) => el.querySelector<HTMLInputElement>(`.discovery-manual-${name}`)!;
                el.removeAttribute('hidden');
                return {
                    el,
                    field,
                    result: () => el.querySelector('.discovery-manual-result')!,
                    async connect(address: string, label: string) {
                        const [ip, port] = address.split(':');
                        field('address').value = ip!;
                        field('port').value = port!;
                        field('label').value = label;
                        const before = sent.length;
                        await waitFor(() => expect(button(el).disabled).toBe(false));
                        button(el).click();
                        await waitFor(() => expect(sent.length).toBe(before + 1));
                        await settle();
                    },
                };
            },
        };
    }

    it('a stale mDNS hit whose offered name was not touched does not rename the phone that answers there', async () => {
        setup();
        saveName(OTHER, 'Living Room');
        saveName(SERIAL, 'Kitchen');
        plug(A, SERIAL);
        const card = panel().card(A, OTHER);
        expect(card.input.value).toBe('Living Room');
        await card.connect();
        await poll();
        await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
        expect([nameOf(OTHER), nameOf(SERIAL)]).toEqual(['Living Room', 'Kitchen']);
    });

    for (const former of ['', OTHER]) {
        it(`a phone at the address of a former device keeps its own name (the former had ${former || 'no serial'})`, async () => {
            setup();
            saveName(SERIAL, 'phone');
            plug(C, former);
            await poll();
            await rename(former || C, 'former');
            unplug(C);
            await poll();
            const card = panel().card(C);
            expect(card.input.value).toBe('former');
            plug(C, SERIAL);
            await card.connect();
            await poll();
            expect(nameOf(SERIAL)).toBe('phone');
        });
    }

    it('a hit whose offered name was not touched sends no name', async () => {
        setup();
        saveName(C, 'container');
        const { sent, card } = panel();
        await card(C).connect();
        expect(sent).toEqual([{ address: C, serial: C }]);
        expect(nameOf(C)).toBe('container');
    });

    it('a name typed and then set back to the offered one sends no name', async () => {
        setup();
        saveName(C, 'container');
        const { sent, card } = panel();
        const c = card(C);
        c.input.value = 'something else';
        c.input.value = ' container ';
        await c.connect();
        expect(sent).toEqual([{ address: C, serial: C }]);
    });

    it('an offered name that is cleared sends no name, and the saved one stays', async () => {
        setup();
        saveName(C, 'container');
        const { sent, card } = panel();
        const c = card(C);
        c.input.value = '';
        await c.connect();
        expect(sent).toEqual([{ address: C, serial: C }]);
        expect(nameOf(C)).toBe('container');
    });

    it('a changed name is sent and saved', async () => {
        setup();
        saveName(SERIAL, 'old');
        plug(A, SERIAL);
        const { sent, card } = panel();
        const c = card(A, SERIAL);
        c.input.value = 'new';
        await c.connect();
        await poll();
        expect(sent).toEqual([{ address: A, serial: SERIAL, label: 'new' }]);
        expect(nameOf(SERIAL)).toBe('new');
    });

    describe('after a connect that failed with a typed name, on the same card', () => {
        async function failedOnce() {
            setup();
            saveName(SERIAL, 'old');
            const p = panel();
            const c = p.card(A, SERIAL);
            c.input.value = 'typed';
            vi.spyOn(AdbClient.prototype, 'connect').mockResolvedValueOnce(`failed to connect to ${A}`);
            await c.connect();
            expect(c.input.value).toBe('typed');
            plug(A, SERIAL);
            return { ...p, c };
        }

        for (const [what, text, name] of [
            ['the same name again', 'typed', 'typed'],
            ['another name', 'second', 'second'],
            ['the offered name put back', 'old', 'old'],
            ['no name: the typed one is withdrawn', '', 'old'],
        ] as const) {
            it(what, async () => {
                const { sent, c } = await failedOnce();
                c.input.value = text;
                await c.connect();
                await poll();
                await waitFor(() => expect(serialReadOn(A)).toBe(SERIAL));
                expect(sent[1]).toEqual({ address: A, serial: SERIAL, label: text });
                expect(nameOf(SERIAL)).toBe(name);
                await elevenMinutes();
                expect(nameOf(SERIAL)).toBe(name);
            });
        }
    });

    it('a card rebuilt by a rescan after a failed connect offers the typed name, and connecting keeps it', async () => {
        setup();
        saveName(SERIAL, 'old');
        await connectFails({ address: A, serial: SERIAL, label: 'typed' });
        plug(A, SERIAL);
        const { sent, card } = panel();
        const c = card(A, SERIAL);
        expect(c.input.value).toBe('typed');
        await c.connect();
        await poll();
        await elevenMinutes();
        expect(sent).toEqual([{ address: A, serial: SERIAL }]);
        expect(nameOf(SERIAL)).toBe('typed');
    });

    it('a name that exists only under the MAC is offered, and saved once it is edited (host)', async () => {
        setup('host');
        resolveMac.mockResolvedValue(MAC);
        saveName(MAC, 'by MAC');
        plug(C, SERIAL);
        const first = panel().card(C, C, MAC);
        expect(first.input.value).toBe('by MAC');
        await first.connect();
        await poll();
        expect(nameOf(SERIAL)).toBeUndefined();

        const again = panel().card(C, C, MAC);
        expect(again.input.value).toBe('by MAC');
        again.input.value = 'edited';
        await again.connect();
        expect(nameOf(SERIAL)).toBe('edited');
    });

    describe('the name cannot be saved', () => {
        const MESSAGE = 'connected, but the name could not be saved';
        for (const [device, serial] of [
            ['a phone', SERIAL],
            ['a container without a serial', ''],
        ] as const) {
            it(`added by hand (${device}): it says so, keeps the text, and can be tried again`, async () => {
                setup();
                const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
                plug(C, serial);
                const store = storeRefusesNames();
                const form = panel().form();
                await form.connect(C, 'typed');
                await waitFor(() => expect(form.result().textContent).toBe(MESSAGE));
                expect(form.result().hasAttribute('hidden')).toBe(false);
                expect(form.result().classList.contains('error')).toBe(true);
                expect(form.field('label').value).toBe('typed');
                expect(form.field('address').value).toBe('10.0.0.9');
                expect(JSON.stringify(logged.mock.calls)).toContain('attempt to write a readonly database');

                store.restore();
                await form.connect(C, form.field('label').value);
                await poll();
                await waitFor(() => expect(form.result().textContent).toBe(`Connected to ${C}`));
                expect(nameOf(serial || C)).toBe('typed');
            });

            for (const hit of [C, SERIAL]) {
                it(`from a scan card (${device}, the hit says ${hit}): it says so, keeps the card and the text, and can be tried again`, async () => {
                    setup();
                    plug(C, serial);
                    const store = storeRefusesNames();
                    const adb = vi.spyOn(AdbClient.prototype, 'connect');
                    const c = panel().card(C, hit);
                    c.input.value = 'typed';
                    await c.connect();
                    expect(adb).toHaveBeenCalledWith(C);
                    await waitFor(() => expect(c.result().textContent).toBe(MESSAGE));
                    expect(c.result().hasAttribute('hidden')).toBe(false);
                    expect(c.input.value).toBe('typed');

                    store.restore();
                    await c.connect();
                    await poll();
                    await waitFor(() => expect(center.getDevice(C)?.descriptor['properties.read']).toBe(true));
                    expect(c.result().hasAttribute('hidden')).toBe(true);
                    expect(nameOf(serial || C)).toBe('typed');
                });
            }
        }

        it('the answer is still a success, with one more field', async () => {
            setup();
            plug(C, SERIAL);
            storeRefusesNames();
            expect(await send('POST', '/api/devices/connect', { address: C, label: 'typed' })).toEqual({
                status: 200,
                json: { success: true, message: `connected to ${C}`, nameSaved: false },
            });
        });

        for (const [what, body, answer] of [
            ['a refused withdraw is logged and answered like any other name', { label: '' }, { nameSaved: false }],
            ['a connect that sends no name stays silent, also when the store refuses to take one back', {}, {}],
        ] as const) {
            it(what, async () => {
                setup();
                saveName(OTHER, 'old');
                await connectFails({ address: A, serial: OTHER, label: 'typed' });
                plug(A, SERIAL);
                const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
                const store = Config.getInstance().db.devices;
                const refused = vi.spyOn(store, 'setLabel').mockImplementation(() => {
                    throw new Error('attempt to write a readonly database');
                });
                expect(await send('POST', '/api/devices/connect', { address: A, ...body })).toEqual({
                    status: 200,
                    json: { success: true, message: `connected to ${A}`, ...answer },
                });
                expect(refused).toHaveBeenCalledWith(IMPLICIT_ADMIN_ID, OTHER, 'old');
                expect(JSON.stringify(logged.mock.calls).includes('the name was not saved')).toBe('label' in body);
            });
        }

        it('a connect without a name, or with one that is saved, answers as before', async () => {
            setup();
            plug(C, SERIAL);
            const plain = { status: 200, json: { success: true, message: `connected to ${C}` } };
            expect(await send('POST', '/api/devices/connect', { address: C, label: 'typed' })).toEqual(plain);
            storeRefusesNames();
            expect(await send('POST', '/api/devices/connect', { address: C })).toEqual(plain);
        });
    });
});
