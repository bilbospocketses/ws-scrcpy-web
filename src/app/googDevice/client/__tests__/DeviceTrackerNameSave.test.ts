// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../../../testSupport/waitFor';
import type GoogDeviceDescriptor from '../../../../types/GoogDeviceDescriptor';
import { DeviceTracker } from '../DeviceTracker';

// Issue 1003: naming a device that reports no serial sent nothing, yet the card
// showed the typed name; and no save looked at the response. These drive the
// card as `buildDeviceRow` builds it, over a stubbed labels route.
const A = '10.0.0.5:5555';
const B = '10.0.0.6:5555';
const PLACEHOLDER = '0123456789ABCDEF';

let stored: Record<string, string>;
let answer: () => Promise<Response>;
let puts: { serial: string; label: string }[];

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

beforeEach(() => {
    stored = {};
    puts = [];
    answer = async () => json(200, { success: true });
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
            if (url !== '/api/devices/labels') return json(200, {});
            if (init?.method !== 'PUT') return json(200, stored);
            const body = JSON.parse(String(init.body)) as { serial: string; label: string };
            puts.push(body);
            const res = await answer();
            if (res.ok) stored[body.serial] = body.label;
            return res;
        }),
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

const device = (udid: string, serial: string | undefined): GoogDeviceDescriptor =>
    ({
        udid,
        state: 'device',
        interfaces: [],
        pid: 0,
        'wifi.interface': '',
        'ro.build.version.release': '12',
        'ro.build.version.sdk': '31',
        'ro.product.manufacturer': 'redroid',
        'ro.product.model': 'redroid12',
        'ro.product.cpu.abi': 'x86_64',
        'ro.serialno': serial,
        'last.update.timestamp': 0,
        'screen.state': 'awake',
        'properties.read': true,
    }) as unknown as GoogDeviceDescriptor;

/** The list as a table refresh draws it: labels fetched once, then every row built. */
async function refresh(devices: GoogDeviceDescriptor[]): Promise<HTMLElement[]> {
    document.body.innerHTML = '<div id="list"></div>';
    const list = document.getElementById('list')!;
    const tracker = Object.create(DeviceTracker.prototype);
    Object.assign(tracker, { id: 'host', params: { hostname: 'localhost', port: 8000, secure: false } });
    const labels = await tracker.fetchRowContext();
    for (const d of devices) tracker.buildDeviceRow(list, d, labels);
    return Array.from(list.querySelectorAll<HTMLElement>('.device-name-cell'));
}

const shown = (cell: HTMLElement) => cell.querySelector('.device-name-text')?.textContent;
const input = (cell: HTMLElement) => cell.querySelector<HTMLInputElement>('.device-name-input');
const error = (cell: HTMLElement) => cell.querySelector('.device-name-error')?.textContent;
const button = (cell: HTMLElement) => cell.querySelector<HTMLButtonElement>('.device-name-edit-btn')!;
const press = (cell: HTMLElement, key: string) => input(cell)!.dispatchEvent(new KeyboardEvent('keydown', { key }));

function type(cell: HTMLElement, name: string): void {
    button(cell).click();
    input(cell)!.value = name;
}

describe('naming a device that has no serial of its own', () => {
    for (const serial of [undefined, '', PLACEHOLDER, 'unknown', 'EMULATOR37X1X11X0']) {
        it(`two of them keep different names after a refresh (${serial || `serial ${JSON.stringify(serial)}`})`, async () => {
            const devices = [device(A, serial), device(B, serial)];
            const [a, b] = await refresh(devices);
            type(a!, 'one');
            press(a!, 'Enter');
            type(b!, 'two');
            press(b!, 'Enter');
            await waitFor(() => expect([shown(a!), shown(b!)]).toEqual(['one', 'two']));

            expect(puts).toEqual([
                { serial: A, label: 'one' },
                { serial: B, label: 'two' },
            ]);
            expect((await refresh(devices)).map(shown)).toEqual(['one', 'two']);
        });
    }

    it('a device with its own serial is still named by it', async () => {
        const [cell] = await refresh([device(A, 'R5CN30ABCDE')]);
        type(cell!, 'phone');
        press(cell!, 'Enter');
        await waitFor(() => expect(shown(cell!)).toBe('phone'));
        expect(puts).toEqual([{ serial: 'R5CN30ABCDE', label: 'phone' }]);
    });
});

describe('a name that is not saved', () => {
    const failures: [string, () => Promise<Response>][] = [
        ['400', async () => json(400, { error: 'x' })],
        ['503', async () => json(503, { error: 'x' })],
        ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
    ];
    for (const [what, fail] of failures) {
        it(`says so, keeps the typed text, and can be tried again (${what})`, async () => {
            stored[A] = 'old';
            const [cell] = await refresh([device(A, '')]);
            type(cell!, 'new');
            answer = fail;
            press(cell!, 'Enter');

            await waitFor(() => expect(error(cell!)).toBe('name not saved, try again'));
            expect(shown(cell!)).toBeUndefined();
            expect(input(cell!)!.value).toBe('new');
            expect(input(cell!)!.readOnly).toBe(false);

            answer = async () => json(200, { success: true });
            button(cell!).click();
            await waitFor(() => expect(shown(cell!)).toBe('new'));
            expect(error(cell!)).toBeUndefined();
        });
    }

    it('escape after a failed save brings the old name back', async () => {
        stored[A] = 'old';
        const [cell] = await refresh([device(A, '')]);
        type(cell!, 'new');
        answer = async () => json(500, {});
        press(cell!, 'Enter');
        await waitFor(() => expect(error(cell!)).toBeTruthy());

        press(cell!, 'Escape');

        expect(shown(cell!)).toBe('old');
    });
});

it('a card whose device has not been read shows no name kept under its address', async () => {
    stored[A] = 'container';
    const unread = { ...device(A, ''), state: 'offline', 'properties.read': false } as GoogDeviceDescriptor;

    const [cell] = await refresh([unread]);

    expect(shown(cell!)).toBe('Unnamed Device');
});

it('escape closes the editor while a save is out, and the late answer changes nothing', async () => {
    for (const late of [json(200, { success: true }), json(500, {})]) {
        stored = { [A]: 'old' };
        let release: (r: Response) => void = () => undefined;
        const out = new Promise<Response>((r) => (release = r));
        answer = () => out;
        const [cell] = await refresh([device(A, '')]);
        type(cell!, 'new');
        press(cell!, 'Enter');

        press(cell!, 'Escape');
        expect(shown(cell!)).toBe('old');

        button(cell!).click();
        input(cell!)!.value = 'typing again';
        release(late);
        for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));

        expect(input(cell!)!.value).toBe('typing again');
        expect(error(cell!)).toBeUndefined();
    }
});

it('enter plus a click sends one save', async () => {
    let release: (r: Response) => void = () => undefined;
    answer = () => new Promise((r) => (release = r));
    const [cell] = await refresh([device(A, 'R5CN30ABCDE')]);
    type(cell!, 'phone');

    press(cell!, 'Enter');
    button(cell!).click();
    press(cell!, 'Enter');
    await waitFor(() => expect(puts.length).toBeGreaterThan(0));
    release(json(200, { success: true }));
    await waitFor(() => expect(shown(cell!)).toBe('phone'));

    expect(puts).toHaveLength(1);
});
