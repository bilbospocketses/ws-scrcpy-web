import { createHash } from 'crypto';
import * as fs from 'fs';
import os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Updating adb from the Dependencies panel stops the running adb, and with it
 * every open stream, while the server stays up. As in a graceful shutdown the
 * streams are closed first as a deliberate stop, and a device kept awake by one
 * gets its own setting back while adb still runs (#1020).
 */
const h = vi.hoisted(() => ({
    order: [] as string[],
    store: new Map<string, unknown>(),
    /** Runs when `adb kill-server` does. */
    onKillServer: undefined as (() => void) | undefined,
}));

vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    const { promisify } = await import('util');
    const execFile = Object.assign(
        () => {
            throw new Error('only the promisified execFile is used');
        },
        {
            [promisify.custom]: async (_file: string, args: readonly string[]) => {
                if (args.includes('kill-server')) {
                    h.order.push('kill-server');
                    h.onKillServer?.();
                }
                return { stdout: '', stderr: '' };
            },
        },
    );
    return { ...actual, default: { ...actual, execFile }, execFile };
});

vi.mock('../Config', () => ({
    Config: {
        getInstance: () => ({
            adbPath: '/deps/adb/adb',
            db: {
                appSettings: {
                    get: (key: string) => h.store.get(key),
                    set: (key: string, value: unknown) => void h.store.set(key, value),
                },
            },
        }),
    },
}));

import { waitFor } from '../../testSupport/waitFor';
import { AdbClient } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import { _resetPendingLabelsForTest, applyPendingLabels } from '../api/pendingLabels';
import { DependencyManager } from '../DependencyManager';
import { liveStreams } from '../liveStreams';
import { stayAwake, stayAwakeKey } from '../stayAwake';
import { GET, ON } from './helpers/phoneSetting';

const SERIAL = 'R58N336CRYD';
const version = '37.0.1';
const ZIP = 'not-a-real-platform-tools-zip-but-deterministic-bytes';
const asset = `platform-tools_r${version}-linux.zip`;
const sha1 = createHash('sha1').update(ZIP).digest('hex');
const xml = `<sdk:sdk-repository><remotePackage path="platform-tools"><archives><archive><complete>
    <size>${Buffer.byteLength(ZIP)}</size><checksum type="sha1">${sha1}</checksum><url>${asset}</url>
    </complete></archive></archives></remotePackage></sdk:sdk-repository>`;

describe('DependencyManager.update("adb") with a stream open', () => {
    let depsDir: string;
    let installedAdb: string;
    let stream: { closeForShutdown(): void };

    beforeEach(async () => {
        h.order.length = 0;
        h.store.clear();
        h.onKillServer = undefined;
        vi.spyOn(os, 'platform').mockReturnValue('linux');
        depsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dm-adb-streams-'));
        installedAdb = path.join(depsDir, 'adb', 'adb');
        fs.mkdirSync(path.dirname(installedAdb), { recursive: true });
        fs.writeFileSync(installedAdb, 'OLD-ADB');
        vi.spyOn(global, 'fetch').mockImplementation(async (input: string | URL | Request) => {
            const url = new URL(String(input instanceof Request ? input.url : input));
            return url.pathname.endsWith('/repository2-3.xml') ? new Response(xml) : new Response(ZIP);
        });
        vi.spyOn(AdbClient.prototype, 'shell').mockImplementation(async (_address, cmd) => {
            if (cmd === GET) return '0';
            // An adb round trip, so work that does not wait for it runs first.
            await new Promise((resolve) => setImmediate(resolve));
            h.order.push(cmd === ON ? 'turn on' : 'restore');
            return cmd === ON ? '' : '0\n';
        });
        // A stream that keeps its phone awake, as ScrcpyConnection does.
        applyPendingLabels({} as never, SERIAL, SERIAL);
        const hold = stayAwake.acquire(SERIAL);
        stream = {
            closeForShutdown: () => {
                h.order.push('close stream');
                hold.release();
            },
        };
        liveStreams.add(stream);
        await waitFor(() => expect(h.order).toEqual(['turn on']));
        h.order.length = 0;
    });

    afterEach(async () => {
        liveStreams.closeAllForShutdown();
        await stayAwake.drain(120_000);
        liveStreams.cancelStop();
        _resetPendingLabelsForTest();
        vi.restoreAllMocks();
        fs.rmSync(depsDir, { recursive: true, force: true });
    });

    function manager(extract: 'works' | 'has a file that cannot be copied' = 'works'): DependencyManager {
        const mgr = new DependencyManager(depsDir);
        mgr.getByName('adb')!.latestVersion = version;
        vi.spyOn(mgr as any, 'extractZip').mockImplementation(async (...args: unknown[]) => {
            const dest = path.join(args[1] as string, 'platform-tools');
            fs.mkdirSync(dest, { recursive: true });
            fs.writeFileSync(path.join(dest, 'adb'), 'NEW-ADB');
        });
        if (extract !== 'works') {
            vi.spyOn(mgr as any, 'copyDirContents').mockRejectedValue(new Error('ENOSPC: no space left on device'));
        }
        return mgr;
    }

    it('closes the stream, puts the setting back, and only then stops adb', async () => {
        const result = await manager().update('adb');

        expect(result.success, result.errorMessage).toBe(true);
        expect(h.order).toEqual(['close stream', 'restore', 'kill-server']);
        expect(h.store.get(stayAwakeKey(SERIAL))).toBeNull();
        expect(fs.readFileSync(installedAdb, 'utf8')).toBe('NEW-ADB');
    });

    it('starts no stream while adb is being replaced, and accepts them again afterwards', async () => {
        let stopping: boolean | undefined;
        h.onKillServer = () => {
            stopping = liveStreams.isStopping();
        };

        await manager().update('adb');

        expect(stopping).toBe(true);
        expect(liveStreams.isStopping()).toBe(false);
    });

    it.each(['works', 'has a file that cannot be copied'] as const)(
        'keeps adb stopped until its files are replaced, and no longer (the copy %s)',
        async (copy) => {
            const during: boolean[] = [];
            const mgr = manager(copy);
            h.onKillServer = () => during.push(AdbDaemonManager.isKeptStopped());
            const replace = (mgr as any).replaceAdbFiles.bind(mgr);
            vi.spyOn(mgr as any, 'replaceAdbFiles').mockImplementation(async (...args: unknown[]) => {
                try {
                    await replace(...args);
                } finally {
                    during.push(AdbDaemonManager.isKeptStopped());
                }
            });
            // The restore, before it, still ran adb.
            await mgr.update('adb');
            expect(h.order).toContain('restore');
            expect(during).toEqual([true, true]);
            expect(AdbDaemonManager.isKeptStopped()).toBe(false);
        },
    );

    it('accepts streams again after an install that failed', async () => {
        const result = await manager('has a file that cannot be copied').update('adb');

        expect(result.success).toBe(false);
        expect(h.order).toEqual(['close stream', 'restore', 'kill-server']);
        expect(liveStreams.isStopping()).toBe(false);
    });

    it('leaves a stop it did not start in force', async () => {
        liveStreams.closeAllForShutdown();

        await manager().update('adb');

        expect(liveStreams.isStopping()).toBe(true);
    });
});
