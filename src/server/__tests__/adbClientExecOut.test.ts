import type { ChildProcess } from 'child_process';
import { getEventListeners } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../testSupport/waitFor';
import { AdbClient, AdbExecError } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import { Logger } from '../Logger';
import { type TempDirHandle, tempDir } from '../util/disposable';
import {
    exited,
    FAKE_PNG,
    failNextSpawns,
    spawned,
    spawnOptions,
    stopFakeAdbs,
    uncaughtDuring,
    writeFakeAdb,
} from './helpers/fakeAdb';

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
    // First, or a replaced `kill` would be what stopFakeAdbs calls.
    vi.restoreAllMocks();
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

    // The flag does nothing off Windows, so what node is asked for is all there is to check.
    it('asks for no console window on Windows, for a capture and for a long-running shell', async () => {
        await client.execOut('ok', [], NEVER_MS);
        client.shellSpawn('ok', 'true');
        expect(spawnOptions).toHaveLength(2);
        expect(spawnOptions.map((options) => options.windowsHide)).toEqual([true, true]);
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

    it('reports a spawn that fails with no file descriptor left as `spawn`, and nothing goes uncaught', async () => {
        failNextSpawns.push('EMFILE');
        const uncaught = await uncaughtDuring(async () => {
            const err = await failure(client.execOut('ok', [], NEVER_MS));
            expect(err.kind).toBe('spawn');
            expect(err.message).toContain('EMFILE');
            expect(err.childEnded).toBeUndefined();
        });
        expect(uncaught).toEqual([]);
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

describe('AdbClient.shellSpawn', () => {
    it('throws when adb cannot be started, logs why, and nothing goes uncaught', async () => {
        const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        failNextSpawns.push('EMFILE');
        const uncaught = await uncaughtDuring(async () => {
            expect(() => client.shellSpawn('ok', 'true')).toThrow('adb could not be started');
        });
        expect(uncaught).toEqual([]);
        expect(warn.mock.calls.flat().join(' ')).toContain('EMFILE');
    });

    it("keeps a later 'error' of a running child, such as a refused kill, from going uncaught", async () => {
        const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        const child = client.shellSpawn('hang', 'true');
        expect(() => child.emit('error', new Error('kill EPERM'))).not.toThrow();
        expect(warn.mock.calls.flat().join(' ')).toContain('kill EPERM');
    });
});

describe('AdbClient.execOut while the daemon is starting', () => {
    let ready: () => void;
    let fail: (err: Error) => void;
    let ensureReady: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        const readiness = new Promise<void>((resolve, reject) => {
            ready = resolve;
            fail = reject;
        });
        ensureReady = vi.spyOn(AdbDaemonManager.getInstance(client.adbPath), 'ensureReady').mockReturnValue(readiness);
    });

    it('rejects an aborted caller at once, and survives the startup failing later', async () => {
        const controller = new AbortController();
        const failed = failure(client.execOut('ok', [], NEVER_MS, controller.signal));
        controller.abort();
        // The daemon is still starting: only the abort can settle this.
        const err = await failed;
        expect(err.kind).toBe('aborted');
        expect(err.childEnded).toBeUndefined();
        expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);

        // Unhandled, this rejection would fail the run.
        fail(new Error('adb never came up'));
        await new Promise((resolve) => setImmediate(resolve));
        expect(spawned).toHaveLength(0);
    });

    it('leaves the shared startup alone for the other callers', async () => {
        const controller = new AbortController();
        const failed = failure(client.execOut('ok', [], NEVER_MS, controller.signal));
        const other = client.execOut('ok', [], NEVER_MS);
        controller.abort();
        await failed;
        ready();
        await expect(other).resolves.toEqual(FAKE_PNG);
    });

    it('does not even wait for the daemon when the caller has already aborted', async () => {
        const err = await failure(client.execOut('ok', [], NEVER_MS, AbortSignal.abort()));
        expect(err.kind).toBe('aborted');
        expect(ensureReady).not.toHaveBeenCalled();
    });

    it('does not start adb for an abort that lands just after the daemon came up', async () => {
        const controller = new AbortController();
        const failed = failure(client.execOut('ok', [], NEVER_MS, controller.signal));
        // Queued behind execOut's own wait on the same promise.
        void Promise.resolve(ensureReady.mock.results[0]?.value).then(() => controller.abort());
        ready();
        expect((await failed).kind).toBe('aborted');
        expect(spawned).toHaveLength(0);
    });

    it('passes a startup failure on, and leaves no listener behind', async () => {
        const controller = new AbortController();
        const result = client.execOut('ok', [], NEVER_MS, controller.signal);
        fail(new Error('adb never came up'));
        await expect(result).rejects.toThrow('adb never came up');
        expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    });
});

describe('AdbClient.execOut: the end of a killed adb', () => {
    /** Start a capture that hangs, and make killing its adb do only what `kill` does. */
    async function hanging(kill: () => boolean, noProgressMs = NEVER_MS) {
        await client.startServer();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const controller = new AbortController();
        const failed = failure(client.execOut('hang', [], noProgressMs, controller.signal));
        await vi.advanceTimersByTimeAsync(0);
        const child = spawned[0]!;
        await output(child)(1);
        return { controller, failed, child, kill: vi.spyOn(child, 'kill').mockImplementation(kill) };
    }

    it('rejects at once, and reports the end only when adb has really gone', async () => {
        const { controller, failed, child, kill } = await hanging(() => true);
        controller.abort();
        const err = await failed;
        const ended = vi.fn();
        void err.childEnded?.then(ended);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(kill).toHaveBeenCalledTimes(1);
        expect(err.childEnded).toBeInstanceOf(Promise);
        expect(ended).not.toHaveBeenCalled();

        kill.mockRestore();
        child.kill('SIGKILL');
        await expect(err.childEnded).resolves.toBe(true);
    });

    it('gives up on an adb that shows no exit within the no-progress window after the kill', async () => {
        const { controller, failed } = await hanging(() => true, 1_000);
        controller.abort();
        const err = await failed;
        const ended = vi.fn();
        void err.childEnded?.then(ended);

        await vi.advanceTimersByTimeAsync(999);
        expect(ended).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(ended).toHaveBeenCalledWith(false);
    });

    it('waits for the exit when kill returns false, as it does for an adb that has just ended', async () => {
        const { controller, failed, child, kill } = await hanging(() => false);
        controller.abort();
        const err = await failed;
        const ended = vi.fn();
        void err.childEnded?.then(ended);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(ended).not.toHaveBeenCalled();

        kill.mockRestore();
        child.kill('SIGKILL');
        await expect(err.childEnded).resolves.toBe(true);
    });

    it.each<[string, (child: ChildProcess) => boolean]>([
        ['returns false', () => false],
        [
            'throws',
            () => {
                throw new Error('kill EINVAL');
            },
        ],
        [
            // What node does for a kill the system refuses.
            "emits 'error' and returns false",
            (child) => {
                child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }));
                return false;
            },
        ],
    ])('gives up only after the no-progress window when kill %s and no exit shows', async (_name, kill) => {
        const { controller, failed, kill: killed } = await hanging(() => kill(spawned[0]!), 1_000);
        controller.abort();
        const err = await failed;
        expect(err.kind).toBe('aborted');
        const ended = vi.fn();
        void err.childEnded?.then(ended);

        await vi.advanceTimersByTimeAsync(999);
        expect(ended).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(ended).toHaveBeenCalledWith(false);
        expect(killed).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['exitCode', 0],
        ['signalCode', 'SIGTERM'],
    ])('does not kill an adb whose %s is already set, before its exit event', async (field, value) => {
        const { controller, failed, child, kill } = await hanging(() => true);
        Object.assign(child, { [field]: value });
        controller.abort();
        const err = await failed;
        await expect(err.childEnded).resolves.toBe(true);
        expect(kill).not.toHaveBeenCalled();
        // It is in fact still running: let stopFakeAdbs wait for its real exit.
        Object.assign(child, { [field]: null });
    });

    it('kills once and settles once, whatever comes after', async () => {
        const { controller, failed, child, kill } = await hanging(() => true, 1_000);
        await vi.advanceTimersByTimeAsync(1_000);
        const err = await failed;
        expect(err.kind).toBe('timeout');

        controller.abort();
        child.emit('error', new Error('late'));
        child.emit('close', 0, null);
        await expect(err.childEnded).resolves.toBe(true);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(kill).toHaveBeenCalledTimes(1);
        expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    });

    it('does not kill an adb that has already exited while its pipes are still open', async () => {
        const { controller, failed, child, kill } = await hanging(() => true);
        child.emit('exit', 0, null);
        controller.abort();
        const err = await failed;
        await expect(err.childEnded).resolves.toBe(true);
        expect(kill).not.toHaveBeenCalled();
    });

    it('has no end to wait for when adb ended by itself or never started', async () => {
        expect((await failure(client.execOut('fail', [], NEVER_MS))).childEnded).toBeUndefined();

        const missing = path.join(dir.path, 'no-such-adb');
        vi.spyOn(AdbDaemonManager.getInstance(missing), 'ensureReady').mockResolvedValue();
        const err = await failure(new AdbClient(missing).execOut('ok', [], NEVER_MS));
        expect(err.kind).toBe('spawn');
        expect(err.childEnded).toBeUndefined();
    });
});

describe('execOut while adb is kept stopped', () => {
    it('is refused, also when the stop comes while adb is still being started, and starts nothing', async () => {
        let started!: () => void;
        const ready = new Promise<void>((resolve) => (started = resolve));
        const ensureReady = vi.spyOn(AdbDaemonManager.getInstance(client.adbPath), 'ensureReady');
        ensureReady.mockReturnValue(ready);
        const late = failure(client.execOut('ok', [], NEVER_MS));
        AdbDaemonManager.keepStopped();
        started();
        expect((await late).kind).toBe('stopped');

        ensureReady.mockRestore();
        expect((await failure(client.execOut('ok', [], NEVER_MS))).kind).toBe('stopped');
        expect(spawned).toHaveLength(0);
    });

    it('a capture that runs is ended by the stop, which waits for its end, and says so', async () => {
        await client.startServer();
        const capture = failure(client.execOut('hang', [], NEVER_MS));
        await waitFor(() => expect(spawned).toHaveLength(1));

        AdbDaemonManager.keepStopped();
        await AdbDaemonManager.stopServer(() => Promise.resolve());

        expect(spawned[0]?.signalCode).toBe('SIGKILL');
        expect((await capture).kind).toBe('stopped');
    });
});
