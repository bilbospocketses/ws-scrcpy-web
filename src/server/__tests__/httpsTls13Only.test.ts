import { constants } from 'crypto';
import * as https from 'https';
import type { AddressInfo } from 'net';
import * as path from 'path';
import type * as tls from 'tls';
import { pathToFileURL } from 'url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ServerItem } from '../../types/Configuration';

// Every HTTPS listener accepts TLS 1.3 only, whatever its config.json entry
// asks for. Nothing about TLS is mocked here: each case starts a real listener
// through HttpServer.start() and dials it with a real client that VERIFIES the
// certificate, so an answer means the handshake was good and a refusal is
// asserted by its own reason, the peer's `protocol_version` alert.

interface Pair {
    cert: string;
    key: string;
}

// The e2e suite's throwaway certificate generator: made in-process, so no
// private key is committed. Imported by URL because tsconfig's rootDir is src/.
const GENERATOR = path.resolve(__dirname, '../../../tests/e2e/support/selfSignedCert.ts');
let pair: Pair;

beforeAll(async () => {
    const generator = (await import(/* @vite-ignore */ pathToFileURL(GENERATOR).href)) as {
        selfSignedCert(commonName?: string): Pair;
    };
    pair = generator.selfSignedCert('localhost');
});

// OpenSSL's text for that alert. The text, not `err.code`: the code is
// ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION when the client meets the alert reading
// and a bare EPROTO when it meets it writing its request, and both happen.
const VERSION_REFUSED = /alert protocol version/;
const ANSWER = 'answered over https';

/** GET / with a client that speaks exactly `version`, trusting only the throwaway certificate. */
function get(port: number, version: tls.SecureVersion): Promise<{ protocol: string | null; body: string }> {
    return new Promise((resolve, reject) => {
        const req = https.get(
            {
                host: 'localhost',
                port,
                path: '/',
                ca: pair.cert,
                rejectUnauthorized: true,
                minVersion: version,
                maxVersion: version,
                agent: false,
            },
            (res) => {
                const protocol = (res.socket as tls.TLSSocket).getProtocol();
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk: string) => {
                    body += chunk;
                });
                res.on('end', () => resolve({ protocol, body }));
            },
        );
        req.on('error', reject);
    });
}

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    vi.restoreAllMocks();
    vi.resetModules();
});

/** Start `entry` through HttpServer on a free port. Returns the bound port and the warnings it logged. */
async function startEntry(entry: ServerItem): Promise<{ port: number; warnings: string[] }> {
    // HttpServer is a process-wide singleton with module-level port records.
    vi.resetModules();
    const { Config } = await import('../Config');
    vi.spyOn(Config, 'getInstance').mockReturnValue({
        servers: [{ ...entry, port: 0 }],
        db: { appSettings: { get: () => undefined } },
    } as never);
    const { Logger } = await import('../Logger');
    const warnings: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
    });

    const { HttpServer } = await import('../services/HttpServer');
    HttpServer.setServeStatic(false);
    HttpServer.addApiHandler({
        handle: async (_req, res) => {
            res.end(ANSWER);
            return true;
        },
    });
    const httpServer = HttpServer.getInstance();
    cleanups.push(() => httpServer.release());
    await httpServer.start();
    const { server } = (await httpServer.getServers())[0]!;
    if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
    return { port: (server.address() as AddressInfo).port, warnings };
}

/** One entry of config.json's advanced `server` array, read the way the app reads it. */
async function advancedEntry(options: Record<string, unknown>): Promise<ServerItem> {
    const { Config } = await import('../Config');
    const written = { secure: true, port: 8443, options: { ...pair, ...options } } as ServerItem;
    return Config._buildServersForTest({ server: [written] }, 8000, null, {})[0]!;
}

async function expectTls13Only(port: number): Promise<void> {
    await expect(get(port, 'TLSv1.2')).rejects.toThrow(VERSION_REFUSED);
    await expect(get(port, 'TLSv1.3')).resolves.toEqual({ protocol: 'TLSv1.3', body: ANSWER });
}

describe('HTTPS listeners accept TLS 1.3 only', () => {
    // The control: the same TLS 1.2 client, trusting the same certificate, is
    // answered by a server that allows TLS 1.2. So a refusal below is about the
    // version, not the certificate and not a client that cannot speak TLS 1.2.
    it('control: the TLS 1.2 client connects to a server that allows TLS 1.2, with this certificate', async () => {
        const server = https.createServer({ ...pair, minVersion: 'TLSv1.2' }, (_req, res) => res.end(ANSWER));
        cleanups.push(() => {
            server.close();
            server.closeAllConnections();
        });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        const { port } = server.address() as AddressInfo;
        await expect(get(port, 'TLSv1.2')).resolves.toEqual({ protocol: 'TLSv1.2', body: ANSWER });
    });

    it('the Local HTTPS listener refuses TLS 1.2 by version and answers TLS 1.3, with no warning', async () => {
        const { buildServerList } = await import('../Config');
        const entry = buildServerList({ httpPort: 8000, httpsPort: 8443, certMaterial: pair }).find((s) => s.secure)!;
        const { port, warnings } = await startEntry(entry);
        await expectTls13Only(port);
        expect(warnings).toEqual([]);
    });

    // Each of these used to bring TLS 1.2 back, take TLS 1.3 away, or throw
    // out of start() before any listener was up.
    const NO_TLS13 = constants.SSL_OP_NO_TLSv1_3;
    it.each<[string, Record<string, unknown>, string[]]>([
        ['minVersion TLSv1.2', { minVersion: 'TLSv1.2' }, ['minVersion "TLSv1.2"']],
        ['maxVersion TLSv1.2', { maxVersion: 'TLSv1.2' }, ['maxVersion "TLSv1.2"']],
        ['secureProtocol', { secureProtocol: 'TLSv1_2_method' }, ['secureProtocol "TLSv1_2_method"']],
        ['secureOptions turning TLS 1.3 off', { secureOptions: NO_TLS13 }, [`secureOptions ${NO_TLS13}`]],
        [
            'secureOptions turning TLS 1.3 off, written as a string',
            { secureOptions: String(NO_TLS13) },
            [`secureOptions "${NO_TLS13}"`],
        ],
        [
            'secureOptions turning TLS 1.3 off beside another option',
            { secureOptions: NO_TLS13 | constants.SSL_OP_CIPHER_SERVER_PREFERENCE },
            [`secureOptions ${NO_TLS13 | constants.SSL_OP_CIPHER_SERVER_PREFERENCE}`],
        ],
        ['secureOptions that is not a number', { secureOptions: true }, ['secureOptions true']],
        ['a minVersion Node does not know', { minVersion: 'nonsense' }, ['minVersion "nonsense"']],
        [
            'all four at once',
            {
                minVersion: 'TLSv1',
                maxVersion: 'TLSv1.2',
                secureProtocol: 'TLSv1_2_method',
                secureOptions: NO_TLS13,
            },
            [
                'minVersion "TLSv1"',
                'maxVersion "TLSv1.2"',
                'secureProtocol "TLSv1_2_method"',
                `secureOptions ${NO_TLS13}`,
            ],
        ],
    ])('an entry with %s still gets TLS 1.3 only, and one warning names what was ignored', async (_n, opts, named) => {
        const { port, warnings } = await startEntry(await advancedEntry(opts));
        await expectTls13Only(port);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('accepts TLS 1.3 only');
        expect(warnings[0]).toContain(`Ignored from its config.json entry: ${named.join(', ')}.`);
    });

    it('an entry that already asks for TLS 1.3, or whose options do not touch the version, logs nothing', async () => {
        const { port, warnings } = await startEntry(
            await advancedEntry({
                minVersion: 'TLSv1.3',
                maxVersion: 'TLSv1.3',
                secureOptions: constants.SSL_OP_CIPHER_SERVER_PREFERENCE | constants.SSL_OP_NO_TLSv1_2,
                // TLS 1.2 suite names only: they do not apply to TLS 1.3, which keeps its own.
                ciphers: 'ECDHE-ECDSA-AES128-GCM-SHA256',
            }),
        );
        await expectTls13Only(port);
        expect(warnings).toEqual([]);
    });

    it('a process-wide TLS 1.2 maximum (NODE_OPTIONS=--tls-max-v1.2) does not leave a listener nobody can reach', async () => {
        const { default: nodeTls } = await import('tls');
        const before = nodeTls.DEFAULT_MAX_VERSION;
        nodeTls.DEFAULT_MAX_VERSION = 'TLSv1.2';
        cleanups.push(() => {
            nodeTls.DEFAULT_MAX_VERSION = before;
        });
        const { port } = await startEntry(await advancedEntry({}));
        await expectTls13Only(port);
    });
});

describe('tls13OnlyOptions', () => {
    it('keeps every other option, clears only the TLS 1.3 bit, and leaves the entry itself alone', async () => {
        const { tls13OnlyOptions } = await import('../tls/tls13Only');
        const entry = {
            cert: 'C',
            key: 'K',
            requestCert: true,
            secureOptions: constants.SSL_OP_NO_TLSv1_3 | constants.SSL_OP_CIPHER_SERVER_PREFERENCE,
        };
        const copy = { ...entry };
        const { options, ignored } = tls13OnlyOptions(entry);
        expect(ignored).toEqual([`secureOptions ${copy.secureOptions}`]);
        expect(options).toEqual({
            cert: 'C',
            key: 'K',
            requestCert: true,
            secureOptions: constants.SSL_OP_CIPHER_SERVER_PREFERENCE,
            minVersion: 'TLSv1.3',
            maxVersion: 'TLSv1.3',
        });
        expect(entry).toEqual(copy);
    });

    // config.json is hand-written: a value that is no number is reported, never
    // turned into one (Number(true) is 1, Number([16384]) is 16384, Number('  ') is 0).
    it.each<[unknown]>([[true], [false], [[16384]], [{}], [''], ['   '], ['not-a-number'], [-1], [1.5]])(
        'secureOptions %j is ignored and named, not turned into a number',
        async (value) => {
            const { tls13OnlyOptions } = await import('../tls/tls13Only');
            const { options, ignored } = tls13OnlyOptions({ secureOptions: value } as never);
            expect(options).toEqual({ minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' });
            expect(ignored).toEqual([`secureOptions ${JSON.stringify(value)}`]);
        },
    );

    it.each<[unknown, number | undefined]>([
        [16384, 16384],
        ['16384', 16384],
        // Has bit 31 set: a 32-bit `&` would turn it negative.
        [constants.SSL_OP_ALL, constants.SSL_OP_ALL],
        [0, undefined],
        [null, undefined],
    ])('secureOptions %j is used as it is, with nothing to report', async (value, used) => {
        const { tls13OnlyOptions } = await import('../tls/tls13Only');
        const { options, ignored } = tls13OnlyOptions({ secureOptions: value } as never);
        expect(options.secureOptions).toBe(used);
        expect(ignored).toEqual([]);
    });
});
