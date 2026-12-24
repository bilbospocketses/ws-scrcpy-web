import type { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../testSupport/waitFor';
import { AdbClient, AdbExecError } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import { type TempDirHandle, tempDir } from '../util/disposable';
import { exited, FAKE_PNG, spawned, stopFakeAdbs, writeFakeAdb } from './helpers/fakeAdb';

// `execOut` against a real child process: see helpers/fakeAdb.ts.
vi.mock('child_process', async (importOriginal) => {
    const { withFakeAdb } = await import('./helpers/fakeAdb');
    return withFakeAdb(await importOriginal<typeof import('child_process')>());
});

/** Far past any test here, so only a test that moves the clock can reach it. */
const NEVER_MS = 3_600_000;

let dir: TempDirHandle;
let client: AdbClient;

beforeEach(() => {
    dir = tempDir('exec-out-');
    client = new AdbClient(writeFakeAdb(dir.path));
});

afterEach(async () => {
    vi.useRealTimers();
    await stopFakeAdbs();
    AdbDaemonManager._resetForTest();
    dir[Symbol.dispose]();
});

/** The error a rejected promise carries, handled at once so it is never "unhandled". */
function failure(promise: Promise<unknown>): Promise<AdbExecError> {
    return promise.then(
        () => {
            throw new Error('expected a rejection');
        },
        (err: unknown) => {
            expect(err).toBeInstanceOf(AdbExecError);
            return err as AdbExecError;
        },
    );
}

/** Resolves once the child has written `count` bytes to stdout and stderr together. */
function output(child: ChildProcess): (count: number) => Promise<void> {
    let seen = 0;
    let wake = (): void => undefined;
    const onData = (chunk: Buffer): void => {
        seen += chunk.length;
        wake();
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    return async (count) => {
        while (seen < count) {
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
    };
}

describe('AdbClient.execOut', () => {
    it('returns stdout byte for byte, and runs `adb -s <serial> exec-out <args>`', async () => {
        await expect(client.execOut('ok', ['screencap', '-p'], NEVER_MS)).resolves.toEqual(FAKE_PNG);

        const argv = await client.execOut('args', ['screencap', '-p'], NEVER_MS);
        expect(JSON.parse(argv.toString())).toEqual(['-s', 'args', 'exec-out', 'screencap', '-p']);
    });

    it('refuses an invalid serial without starting adb', async () => {
        await expect(client.execOut('-H', [], NEVER_MS)).rejects.toThrow('invalid adb serial');
        expect(spawned).toHaveLength(0);
    });

    it('kills adb once it has produced nothing for the no-progress limit', async () => {
        await client.startServer();
        // Only the clock is fake: the child process and its pipes are real.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const settled = vi.fn();
        const failed = failure(client.execOut('hang', [], 1_000)).finally(settled);
        await vi.advanceTimersByTimeAsync(0);
        const child = spawned[0]!;
        await output(child)(1);

        await vi.advanceTimersByTimeAsync(999);
        expect(settled).not.toHaveBeenCalled();
        expect(child.killed).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect((await failed).kind).toBe('timeout');
        await exited(child);
    });

    it('does not kill slow output that keeps coming, on stdout or on stderr', async () => {
        await client.startServer();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const result = client.execOut('steps', [], 1_000);
        result.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(0);
        const child = spawned[0]!;
        const received = output(child);

        // Six gaps of 900 ms, each ended by one byte: 5.4 limits' worth in all.
        for (let step = 0; step < 6; step++) {
            await vi.advanceTimersByTimeAsync(900);
            expect(child.killed, `killed before step ${step}`).toBe(false);
            fs.writeFileSync(path.join(dir.path, `step-${step}`), '');
            await received(step + 1);
        }
        fs.writeFileSync(path.join(dir.path, 'last'), '');

        // The stdout half only: stderr is progress, not output.
        await expect(result).resolves.toEqual(Buffer.from('xxx'));
    });

    it('kills adb when the output passes the 32 MiB cap', async () => {
        const err = await failure(client.execOut('flood', [], NEVER_MS));
        expect(err.message).toContain('exceeded 33554432 bytes');
        await exited(spawned[0]!);
    });

    it('reports a non-zero exit as `exit`, with what adb said on stderr', async () => {
        const err = await failure(client.execOut('fail', [], NEVER_MS));
        expect(err.kind).toBe('exit');
        expect(err.message).toContain("device 'fail' not found");
    });

    it('reports a child something else killed as `exit`, not as a timeout', async () => {
        const failed = failure(client.execOut('hang', [], NEVER_MS));
        await waitFor(() => expect(spawned).toHaveLength(1));
        spawned[0]!.kill('SIGKILL');
        expect((await failed).kind).toBe('exit');
    });

    it('reports a binary that cannot be started as `spawn`', async () => {
        const missing = path.join(dir.path, 'no-such-adb');
        // The daemon manager would wait minutes for a missing binary to appear.
        vi.spyOn(AdbDaemonManager.getInstance(missing), 'ensureReady').mockResolvedValue();
        const err = await failure(new AdbClient(missing).execOut('ok', [], NEVER_MS));
        expect(err.kind).toBe('spawn');
    });

    it('kills adb when the caller aborts', async () => {
        const controller = new AbortController();
        const failed = failure(client.execOut('hang', [], NEVER_MS, controller.signal));
        await waitFor(() => expect(spawned).toHaveLength(1));
        controller.abort();
        expect((await failed).kind).toBe('aborted');
        await exited(spawned[0]!);
    });

    it('does not start adb for a caller that aborted while the daemon was starting', async () => {
        const controller = new AbortController();
        const failed = failure(client.execOut('hang', [], NEVER_MS, controller.signal));
        controller.abort();
        expect((await failed).kind).toBe('aborted');
        expect(spawned).toHaveLength(0);
    });
});
