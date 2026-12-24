import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../testSupport/waitFor';
import { AdbClient } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import { DeviceDiscoveryApi } from '../api/DeviceDiscoveryApi';
import { SCREENSHOT_PATH, ScreenshotApi } from '../api/ScreenshotApi';
import { Config } from '../Config';
import { EnvName } from '../EnvName';
import { getInstanceToken } from '../security/instanceToken';
import { createHttpRequestHandler } from '../services/HttpServer';
import { type TempDirHandle, tempDir } from '../util/disposable';
import {
    exited,
    FAKE_PNG,
    failNextSpawns,
    spawned,
    stopFakeAdbs,
    uncaughtDuring,
    writeFakeAdb,
} from './helpers/fakeAdb';

// The route end to end: a real HTTP client, the production dispatch chain, the
// real AdbClient, and a real child process standing in for adb (helpers/fakeAdb.ts).
vi.mock('child_process', async (importOriginal) => {
    const { withFakeAdb } = await import('./helpers/fakeAdb');
    return withFakeAdb(await importOriginal<typeof import('child_process')>());
});

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const saved = { CONFIG: process.env[EnvName.CONFIG_PATH], DEPS: process.env['DEPS_PATH'] };

let dir: TempDirHandle;
let screenshotApi: ScreenshotApi;
let server: http.Server | undefined;

beforeEach(() => {
    dir = tempDir('screenshot-http-');
    fs.writeFileSync(path.join(dir.path, 'config.json'), JSON.stringify({ webPort: 8000 }));
    process.env[EnvName.CONFIG_PATH] = path.join(dir.path, 'config.json');
    process.env['DEPS_PATH'] = path.join(dir.path, 'deps');
    Config._resetForTest();
    screenshotApi = new ScreenshotApi(new AdbClient(writeFakeAdb(dir.path)));
});

afterEach(async () => {
    const closing = server;
    server = undefined;
    if (closing) {
        closing.closeAllConnections();
        await new Promise((resolve) => closing.close(resolve));
    }
    // First, or a replaced `kill` would be what stopFakeAdbs calls.
    vi.restoreAllMocks();
    await stopFakeAdbs();
    AdbDaemonManager._resetForTest();
    Config._resetForTest();
    if (saved.CONFIG === undefined) delete process.env[EnvName.CONFIG_PATH];
    else process.env[EnvName.CONFIG_PATH] = saved.CONFIG;
    if (saved.DEPS === undefined) delete process.env['DEPS_PATH'];
    else process.env['DEPS_PATH'] = saved.DEPS;
    dir[Symbol.dispose]();
});

type Handlers = Parameters<typeof createHttpRequestHandler>[0];

async function listen(handlers: Handlers): Promise<number> {
    const listening = http.createServer(createHttpRequestHandler(handlers, undefined, false));
    server = listening;
    await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
    return (listening.address() as AddressInfo).port;
}

function open(port: number, udid: string, method = 'POST', headers: Record<string, string> = {}): http.ClientRequest {
    return http.request({
        host: '127.0.0.1',
        port,
        method,
        path: `${SCREENSHOT_PATH}?udid=${udid}`,
        headers: { cookie: `ws_scrcpy_token=${getInstanceToken()}`, ...headers },
    });
}

function send(request: http.ClientRequest): Promise<{ status: number | undefined; body: Buffer }> {
    return new Promise((resolve, reject) => {
        request.on('error', reject);
        request.on('response', (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('error', reject);
            response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks) }));
        });
        request.end();
    });
}

describe('the screenshot route over HTTP', () => {
    it('kills adb when the client disconnects, and frees the device', async () => {
        const port = await listen([screenshotApi]);
        const leaving = open(port, 'hang');
        leaving.on('error', () => undefined);
        leaving.end();
        await waitFor(() => expect(spawned).toHaveLength(1));
        expect((await send(open(port, 'hang'))).status).toBe(409);

        leaving.destroy();
        await exited(spawned[0]!);

        const again = open(port, 'hang');
        again.on('error', () => undefined);
        again.end();
        await waitFor(() => expect(spawned).toHaveLength(2));
    });

    it('starts no second adb for a device until the killed one is gone', async () => {
        const port = await listen([screenshotApi]);
        const leaving = open(port, 'hang');
        leaving.on('error', () => undefined);
        leaving.end();
        await waitFor(() => expect(spawned).toHaveLength(1));
        // The kill is requested, but this adb takes its time to go.
        const kill = vi.spyOn(spawned[0]!, 'kill').mockReturnValue(true);
        leaving.destroy();
        await waitFor(() => expect(kill).toHaveBeenCalledTimes(1));

        expect((await send(open(port, 'hang'))).status).toBe(409);
        expect(spawned).toHaveLength(1);

        kill.mockRestore();
        spawned[0]!.kill('SIGKILL');
        await exited(spawned[0]!);
        const again = open(port, 'hang');
        again.on('error', () => undefined);
        again.end();
        await waitFor(() => expect(spawned).toHaveLength(2));
    });

    it('keeps the device while waiting for the end of an adb that kill could not stop', async () => {
        const port = await listen([screenshotApi]);
        const leaving = open(port, 'hang');
        leaving.on('error', () => undefined);
        leaving.end();
        await waitFor(() => expect(spawned).toHaveLength(1));
        const kill = vi.spyOn(spawned[0]!, 'kill').mockReturnValue(false);
        leaving.destroy();
        await waitFor(() => expect(kill).toHaveBeenCalledTimes(1));

        expect((await send(open(port, 'hang'))).status).toBe(409);
        expect(spawned).toHaveLength(1);
    });

    it('answers 502 and frees the device when adb cannot be started at all', async () => {
        const port = await listen([screenshotApi]);
        failNextSpawns.push('EMFILE');
        const uncaught = await uncaughtDuring(async () => {
            const failed = await send(open(port, 'ok'));
            expect(failed.status).toBe(502);
            expect(JSON.parse(failed.body.toString())).toEqual({ error: 'adb could not be started' });
        });
        expect(uncaught).toEqual([]);
        expect((await send(open(port, 'ok'))).status).toBe(200);
    });

    it('cannot be triggered by a page on another port', async () => {
        const port = await listen([screenshotApi]);
        // An image tag: a GET that carries the cookie and no Origin.
        expect((await send(open(port, 'ok', 'GET'))).status).toBe(405);
        // A script or a form: a POST that names its origin.
        const foreign = open(port, 'ok', 'POST', { origin: `http://127.0.0.1:${port + 1}` });
        expect((await send(foreign)).status).toBe(403);
        expect(spawned).toHaveLength(0);
    });
});

// The same proof PairingApi has: DeviceDiscoveryApi claims every /api/devices
// url and 404s what it does not recognize, so it must come second.
describe('ScreenshotApi registration order (real dispatch chain)', () => {
    it('serves the route when ScreenshotApi is registered BEFORE DeviceDiscoveryApi', async () => {
        const port = await listen([screenshotApi, new DeviceDiscoveryApi()]);
        const response = await send(open(port, 'ok'));
        expect(response.status).toBe(200);
        expect(response.body).toEqual(FAKE_PNG);
    });

    it('404s the same route when DeviceDiscoveryApi is registered first', async () => {
        const port = await listen([new DeviceDiscoveryApi(), screenshotApi]);
        const response = await send(open(port, 'ok'));
        expect(response.status).toBe(404);
        expect(JSON.parse(response.body.toString())).toEqual({ error: 'Not found' });
    });

    it('index.ts registers them in that order', () => {
        const code = fs.readFileSync(path.join(REPO_ROOT, 'src', 'server', 'index.ts'), 'utf8');
        const screenshot = code.search(/^\s*HttpServer\.addApiHandler\(screenshotApi\);/m);
        const discovery = code.search(/^\s*HttpServer\.addApiHandler\(discoveryApi\);/m);
        expect(screenshot).toBeGreaterThan(-1);
        expect(discovery).toBeGreaterThan(screenshot);
    });
});
