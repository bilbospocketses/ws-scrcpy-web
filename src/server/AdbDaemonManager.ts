import { type ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { AdbExecError } from './AdbClient';
import { Logger } from './Logger';

const execFileAsync = promisify(execFile);

type State = 'idle' | 'starting' | 'ready' | 'killed';

const WAIT_FOR_BINARY_MS = 5 * 60 * 1000;
const DAEMON_START_TIMEOUT_MS = 30_000;
const KILL_SERVER_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 250;
/** How long a stop waits for adb clients that were already running, before it kills them (`stopServer`). */
const CLIENTS_END_MS = 1_000;
/** How long it then waits for the exit of those it killed. */
const KILLED_END_MS = 1_000;

/** A running adb process as a stop needs it: a child process, or a terminal's. */
export interface AdbProcess {
    readonly pid: number;
    kill(): unknown;
}

export interface EnsureReadyOpts {
    /**
     * Per-call max wait. If undefined, wait indefinitely up to the manager's
     * internal binary-wait + daemon-start budget. If set, the call rejects
     * with AdbExecError(timeout) after `waitMs` without disturbing the
     * underlying in-flight spawn (a subsequent caller without a timeout can
     * still pick up the same in-flight).
     */
    waitMs?: number;
}

/**
 * Owns the lifecycle of a single `adb start-server` daemon for a given
 * adbPath. All AdbClient instances delegate to this singleton for
 * daemon-readiness, so 7+ production call sites that previously could race
 * independent spawn invocations now cooperatively await one coordinated
 * spawn.
 *
 * State machine: idle → starting → ready → (kill) → killed → starting → ready
 *  - idle: no spawn attempted yet, or last spawn failed (retryable).
 *  - starting: spawn in flight.
 *  - ready: daemon believed up; ensureReady() returns immediately.
 *  - killed: kill() invoked; next ensureReady() re-spawns.
 *
 * Over all of it stands `keepStopped()`: while a shutdown or an update needs adb
 * to stay stopped, ensureReady() refuses in every state.
 *
 * Single-flight: concurrent ensureReady() callers share one in-flight spawn
 * via the `inflight` field.
 */
export class AdbDaemonManager {
    private static instances = new Map<string, AdbDaemonManager>();
    /** Everyone who needs adb to stay stopped just now; see `keepStopped`. */
    private static readonly stops = new Set<symbol>();
    /** adb processes this server started that have not ended yet, each with its end. */
    private static readonly clients = new Map<AdbProcess, Promise<unknown>>();
    private static readonly log = Logger.for('AdbDaemonManager');

    private state: State = 'idle';
    private inflight: Promise<void> | null = null;
    public readonly cwd: string;

    protected constructor(public readonly adbPath: string) {
        this.cwd = path.dirname(adbPath);
    }

    static getInstance(adbPath: string): AdbDaemonManager {
        let inst = AdbDaemonManager.instances.get(adbPath);
        if (!inst) {
            inst = new AdbDaemonManager(adbPath);
            AdbDaemonManager.instances.set(adbPath, inst);
        }
        return inst;
    }

    /** Test-only: clear instance cache so each test starts fresh. */
    static _resetForTest(): void {
        AdbDaemonManager.instances.clear();
        AdbDaemonManager.stops.clear();
        AdbDaemonManager.clients.clear();
    }

    /**
     * From now until the returned function is called, nothing in this server
     * starts adb. For a graceful shutdown (which never calls it), an app update
     * (when the apply failed) and an adb update (when it is over, done or
     * failed). Each has its own, so an update that ends does not let adb start
     * under a shutdown that began meanwhile.
     *
     * Every adb CLIENT is refused, not only `start-server`: a client that finds
     * no server starts one by itself. On Windows either would also hold
     * `adb.exe` while it is being replaced. A refused call fails at once with
     * `AdbExecError('stopped')`.
     */
    static keepStopped(): () => void {
        const stop = Symbol('adb stop');
        AdbDaemonManager.stops.add(stop);
        return () => {
            AdbDaemonManager.stops.delete(stop);
        };
    }

    static isKeptStopped(): boolean {
        return AdbDaemonManager.stops.size > 0;
    }

    /**
     * Throws while adb is kept stopped. Anything that runs the adb binary
     * outside `AdbClient` calls this immediately before it does.
     */
    static assertMayRun(adbPath: string, args: readonly string[]): void {
        if (AdbDaemonManager.isKeptStopped()) {
            throw new AdbExecError(
                'stopped',
                adbPath,
                args,
                new Error('adb is stopped while the server shuts down or an update replaces files'),
            );
        }
    }

    /**
     * Note a running adb process until `ended` settles, so that a stop can wait
     * for it and, if it does not end, kill it (`stopServer`).
     */
    static track(client: AdbProcess, ended: Promise<unknown>): void {
        const forget = () => void AdbDaemonManager.clients.delete(client);
        AdbDaemonManager.clients.set(client, ended.then(forget, forget));
    }

    /** `track` for a child process; its end is the operating system's exit event. */
    static trackChild(child: ChildProcess | undefined): void {
        if (child?.pid === undefined) return; // it never started
        const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
        AdbDaemonManager.track({ pid: child.pid, kill: () => child.kill('SIGKILL') }, ended);
    }

    /**
     * Stop the adb server with `kill` (an `adb kill-server`), for good while it
     * is kept stopped.
     *
     * One kill is not enough then: a client started a moment earlier may not
     * have reached the server yet, find it gone and start a new one. So this
     * waits for the clients that were running, which end quickly once their
     * server is gone. One still running after `CLIENTS_END_MS` may be hanging on
     * a device, or may be so slow that it has yet to look for the server, and
     * nothing tells the two apart, so it is killed. Then, if there were any, the
     * server is killed once more: by now none is left that could start another.
     * A client whose end the kill does not bring is logged as an error, by pid,
     * and the stop goes on.
     *
     * Throws what the first kill threw, unless the second one succeeded.
     */
    static async stopServer(kill: () => Promise<unknown>): Promise<void> {
        for (const manager of AdbDaemonManager.instances.values()) manager.forgetServer();
        const running = [...AdbDaemonManager.clients.keys()];
        if (!AdbDaemonManager.isKeptStopped() || running.length === 0) {
            await kill();
            return;
        }
        let failure: unknown;
        try {
            await kill();
        } catch (err) {
            // Not the end of it: a server that is only just starting is not
            // there to be killed yet.
            failure = err;
        }
        const late = await AdbDaemonManager.stillRunning(running, CLIENTS_END_MS);
        for (const client of late) {
            try {
                client.kill();
            } catch {
                // Its end is what counts, and that is checked next.
            }
        }
        const stuck = await AdbDaemonManager.stillRunning(late, KILLED_END_MS);
        if (stuck.length > 0) {
            AdbDaemonManager.log.error(
                `adb processes still running after the kill, end not proven: pid ${stuck.map((c) => c.pid).join(', ')}`,
            );
        }
        try {
            await kill();
        } catch {
            // Usual: none was started again.
            if (failure !== undefined) throw failure;
        }
    }

    /** Wait for these to end, at most `timeoutMs`; returns those that have not. */
    private static async stillRunning(clients: AdbProcess[], timeoutMs: number): Promise<AdbProcess[]> {
        const ends = clients.map((client) => AdbDaemonManager.clients.get(client));
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
            Promise.all(ends),
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, timeoutMs);
            }),
        ]);
        clearTimeout(timer);
        return clients.filter((client) => AdbDaemonManager.clients.has(client));
    }

    /** The server is about to be gone, whoever started it. */
    private forgetServer(): void {
        if (this.state === 'idle') return;
        this.state = 'killed';
        this.inflight = null;
    }

    isReady(): boolean {
        return this.state === 'ready';
    }

    getState(): State {
        return this.state;
    }

    async ensureReady(opts: EnsureReadyOpts = {}): Promise<void> {
        AdbDaemonManager.assertMayRun(this.adbPath, ['start-server']);
        if (this.state === 'ready') return;
        if (!this.inflight) {
            this.inflight = this.spawnLifecycle();
            // Suppress unhandled-rejection on the stored inflight: every
            // consumer attaches its own awaits/handlers via the returned
            // promise (or the race below). The stored field exists only so
            // concurrent callers share the work — it's not awaited directly.
            this.inflight.catch(() => {
                /* tracked by callers */
            });
        }
        const inflight = this.inflight;
        if (opts.waitMs === undefined) {
            return inflight;
        }
        let timer: NodeJS.Timeout | undefined;
        const timeoutPromise = new Promise<void>((_, reject) => {
            timer = setTimeout(() => {
                reject(
                    new AdbExecError(
                        'timeout',
                        this.adbPath,
                        ['start-server'],
                        new Error(`adb daemon not ready within ${opts.waitMs}ms`),
                    ),
                );
            }, opts.waitMs);
        });
        // §25 — using-declaration replaces the prior try/finally clearTimeout.
        // Captures `timer` by reference; the setTimeout callback above assigns
        // it synchronously inside the Promise executor (executors run sync),
        // so dispose sees the populated handle on every exit path.
        using _timerCleanup = {
            [Symbol.dispose](): void {
                if (timer) clearTimeout(timer);
            },
        };
        await Promise.race([inflight, timeoutPromise]);
    }

    /**
     * Terminate the daemon via `adb kill-server`. Used by clean-shutdown paths
     * (SIGINT/SIGTERM) so the daemon doesn't outlive our process tree and hold
     * port 5037 / file handles on the install dir.
     *
     * No-op when state is `idle` or `killed` and no adb client of ours is
     * running. With one running, the state proves nothing: a terminal or a file
     * download starts a server by itself, past `ensureReady()`, and the stop of
     * an adb update may still be waiting for its clients, which a shutdown must
     * not run ahead of.
     *
     * If kill() races an in-flight spawn (Ctrl+C during cold-start), the
     * state transitions to `killed` immediately; the in-flight spawn's
     * settle path checks the state and won't overwrite `killed` back to
     * `ready`. The kill-server exec itself is best-effort — fires regardless
     * of whether the daemon actually came up, since kill-server is a no-op
     * against a non-running daemon on a present binary.
     */
    async kill(): Promise<void> {
        const believedDown = this.state === 'idle' || this.state === 'killed';
        if (believedDown && AdbDaemonManager.clients.size === 0) return;
        this.forgetServer();
        await AdbDaemonManager.stopServer(() => this.executeKillServer());
    }

    private async spawnLifecycle(): Promise<void> {
        this.state = 'starting';
        try {
            await this.waitForBinary(WAIT_FOR_BINARY_MS);
            AdbDaemonManager.assertMayRun(this.adbPath, ['start-server']);
            await this.spawnDetachedDaemon(DAEMON_START_TIMEOUT_MS);
            // If kill() ran during the in-flight spawn, state is already
            // 'killed' — don't overwrite it back to 'ready'.
            if (this.state === 'starting') {
                this.state = 'ready';
            }
            this.inflight = null;
        } catch (err) {
            if (this.state === 'starting') {
                this.state = 'idle';
            }
            this.inflight = null;
            throw err;
        }
    }

    /**
     * Polls for the adb binary to appear on disk. The dep manager downloads
     * adb in the background on first launch; this loop bridges the gap so
     * the daemon spawn doesn't fail with ENOENT during a cold install.
     */
    protected async waitForBinary(timeoutMs: number): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        while (!fs.existsSync(this.adbPath)) {
            // A stop ends the wait too, or it would keep the process alive.
            AdbDaemonManager.assertMayRun(this.adbPath, ['start-server']);
            if (Date.now() >= deadline) {
                throw new AdbExecError(
                    'spawn',
                    this.adbPath,
                    ['start-server'],
                    new Error(`adb binary not present after ${timeoutMs}ms wait`),
                );
            }
            await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        }
    }

    /**
     * Spawn `adb start-server` with `detached: true` so the daemon escapes
     * Node's Windows job object. Without detach, Node's child_process puts
     * adb in a job with kill-on-job-close — when `adb start-server` returns
     * (or times out), the OS kills every descendant including the daemon
     * `adb fork-server` child. Result: daemon NEVER survives our spawn.
     *
     * `detached: true` on Windows uses CREATE_NEW_PROCESS_GROUP which
     * excludes the spawned process from Node's job, matching what
     * PowerShell's `adb start-server` does (it works flawlessly there).
     *
     * Watches exit code: 0 = daemon spawned and parent exited normally;
     * non-zero = adb reported failure (stderr appended to error message).
     * Safety timeout kills the parent if adb hangs.
     */
    protected spawnDetachedDaemon(timeoutMs: number): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const proc = spawn(this.adbPath, ['start-server'], {
                cwd: this.cwd,
                detached: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
            });
            AdbDaemonManager.trackChild(proc);
            let stderrBuf = '';
            let stdoutBuf = '';
            let settled = false;
            const settleOk = (): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                // Release Node's reference to the child so its stdio pipes
                // don't keep our event loop alive. The detached daemon
                // grandchild continues running in its own process group.
                proc.unref();
                resolve();
            };
            const settleErr = (err: AdbExecError): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            };

            proc.stdout?.on('data', (chunk: Buffer) => {
                stdoutBuf += chunk.toString();
            });
            proc.stderr?.on('data', (chunk: Buffer) => {
                stderrBuf += chunk.toString();
            });

            proc.on('error', (err) => {
                settleErr(new AdbExecError('spawn', this.adbPath, ['start-server'], err));
            });

            proc.on('exit', (code) => {
                if (code === 0) {
                    settleOk();
                } else {
                    const detail = (stderrBuf + stdoutBuf).trim() || `adb start-server exited with code ${code}`;
                    settleErr(new AdbExecError('exit', this.adbPath, ['start-server'], new Error(detail)));
                }
            });

            const timer = setTimeout(() => {
                try {
                    proc.kill();
                } catch {
                    /* best-effort */
                }
                settleErr(
                    new AdbExecError('timeout', this.adbPath, ['start-server'], new Error(`${timeoutMs}ms deadline`)),
                );
            }, timeoutMs);
            timer.unref();
        });
    }

    /**
     * Fires `adb kill-server`. Direct execFile (not through AdbClient) to
     * avoid recursing into ensureReady() during teardown. Classifies the
     * error so AdbClient's existing AdbExecError surface stays intact.
     */
    protected async executeKillServer(): Promise<void> {
        try {
            await execFileAsync(this.adbPath, ['kill-server'], {
                maxBuffer: 1024 * 1024,
                cwd: this.cwd,
                timeout: KILL_SERVER_TIMEOUT_MS,
                killSignal: 'SIGKILL',
                windowsHide: true,
            });
        } catch (err) {
            const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string; code?: string | number };
            if (e?.killed && (e.signal === 'SIGKILL' || e.signal === 'SIGTERM')) {
                throw new AdbExecError('timeout', this.adbPath, ['kill-server'], err);
            }
            if (e?.code === 'ENOENT' || e?.code === 'EACCES') {
                throw new AdbExecError('spawn', this.adbPath, ['kill-server'], err);
            }
            if (typeof e?.code === 'number') {
                throw new AdbExecError('exit', this.adbPath, ['kill-server'], err);
            }
            throw new AdbExecError('unknown', this.adbPath, ['kill-server'], err);
        }
    }
}
