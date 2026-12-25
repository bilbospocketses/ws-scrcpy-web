import { AdbDaemonManager } from './AdbDaemonManager';
import { liveStreams } from './liveStreams';
import { stayAwake } from './stayAwake';
import { type ReapOwnAdbDeps, reapOwnAdbOnWindows } from './util/reapOwnAdb';

/**
 * Reap the app's OWN adb daemon on Windows after `adb kill-server`, by
 * executable path: only processes running `adbPath` (`Config.adbPath`) are
 * killed, each with its tree. Returns how many were killed.
 *
 * `adb kill-server` alone leaves the app's daemon behind when it was spawned
 * detached (escaping the Node job object) or had stuck transports / in-flight
 * forwards; this belt-and-braces kill catches those.
 *
 * It used to be `taskkill /F /IM adb.exe /T`, which also killed every OTHER
 * adb on the machine -- Android Studio's, a developer's own platform-tools
 * daemon -- dropping their devices whenever this app exited. Other tools' adb
 * must survive the app's exit, so the match is the binary's path, not its
 * image name. See `util/reapOwnAdb.ts`.
 *
 * Never throws; a no-op on non-Windows platforms.
 */
export async function reapStrayAdbOnWindows(adbPath: string, deps?: ReapOwnAdbDeps): Promise<number> {
    return reapOwnAdbOnWindows(adbPath, deps);
}

/**
 * How long a path that stops adb waits for the stay-awake restores. An adb
 * round trip takes milliseconds, and an unreachable device would otherwise hold
 * the stop for adb's own 30 s; this leaves the rest of the graceful teardown
 * room inside index.ts's 10 s exit watchdog.
 */
const STAY_AWAKE_RESTORE_MS = 3000;

/**
 * What every path that is about to stop adb does first: the graceful shutdown,
 * an update's pre-apply hygiene (UpdateService) and an adb update
 * (DependencyManager).
 *
 * Closes the open streams as a deliberate stop. Killing adb kills each
 * session's scrcpy-server, and a session still open then fails with 4005 (or
 * 1006, once the WS server's release terminates the socket), so a viewer saw
 * "stream failed" over a stop they asked for. Closed and released here with
 * 1001, the exit kill-server causes finds the session already gone. See
 * liveStreams.ts.
 *
 * Closing them queues the restore of each held device's stay-awake setting
 * (#1020), which needs adb, so it waits for those, at most
 * `STAY_AWAKE_RESTORE_MS`. A device not done by then keeps its saved value.
 *
 * Never throws. No new stream starts from here on; a caller whose process goes
 * on running calls `liveStreams.cancelStop()`.
 */
export async function closeStreamsBeforeAdbStops(log: {
    info(message: string): void;
    warn(message: string): void;
}): Promise<void> {
    const streams = liveStreams.closeAllForShutdown();
    if (streams > 0) {
        log.info(`Closed ${streams} open stream(s) (1001 server shutting down)`);
    }
    try {
        const unrestored = await stayAwake.drain(STAY_AWAKE_RESTORE_MS);
        if (unrestored.length > 0) {
            log.warn(
                `stay awake not restored yet on ${unrestored.join(', ')}; the old value stays saved and goes back ` +
                    'when the server next reaches the device',
            );
        }
    } catch (err) {
        log.warn(`waiting for the stay-awake restores failed (continuing): ${(err as Error).message}`);
    }
}

/** What the graceful teardown acts on. index.ts passes the real ones; tests pass fakes. */
export interface GracefulShutdownSteps {
    log: { info(message: string): void; warn(message: string): void };
    adbPath: string;
    /** `adb kill-server` through the scanner's client. */
    killAdbServer: () => Promise<void>;
    /** The services index.ts started, released in order. */
    services: readonly { getName(): string; release(): void }[];
    /** Snapshot and close the SQLite store (`backupAndCloseStore`). */
    backupStore: () => void;
    /** Defaults to `reapStrayAdbOnWindows`. */
    reapStrayAdb?: (adbPath: string) => Promise<number>;
    /** Defaults to `process.platform`. */
    platform?: NodeJS.Platform;
}

/**
 * The teardown `gracefulShutdown` in index.ts runs: close the open streams, put
 * back the stay-awake settings they held, stop the adb daemon we own for good
 * and release the running services, then the store.
 * Lives here rather than in index.ts so its ORDER can be tested; index.ts keeps
 * the run-once guard.
 */
export async function runGracefulShutdown(steps: GracefulShutdownSteps): Promise<void> {
    const { log, adbPath } = steps;
    const platform = steps.platform ?? process.platform;
    // FIRST, before kill-server.
    await closeStreamsBeforeAdbStops(log);
    // For the rest of this process: a device poll or any other call that comes
    // late would start adb again and leave it behind.
    AdbDaemonManager.keepStopped();
    log.info('Stopping adb daemon (kill-server) ...');
    try {
        await steps.killAdbServer();
    } catch (err) {
        log.warn(`adb kill-server during exit failed: ${(err as Error).message}`);
    }
    // The own-adb reaper is Windows-only (reapStrayAdbOnWindows no-ops
    // elsewhere); only log it where it actually runs, so Linux/macOS logs
    // don't carry a Windows-only line that does nothing. It stops only
    // processes running config.adbPath -- another tool's adb (Android
    // Studio's) must survive this app's exit.
    if (platform === 'win32') {
        log.info(`Stopping any leftover own adb (${adbPath}) ...`);
    }
    const reaped = await (steps.reapStrayAdb ?? reapStrayAdbOnWindows)(adbPath);
    if (reaped > 0) {
        log.info(`Reaped ${reaped} own adb process(es) left after kill-server`);
    }
    steps.services.forEach((service) => {
        log.info(`Stopping ${service.getName()} ...`);
        service.release();
    });
    // Snapshot the SQLite store (the last-good `.bak` the corrupt-recovery
    // path restores from), then close it so SQLite checkpoints the WAL into
    // wsscrcpy.db (finding 10.21). LAST on purpose: kill-server and the
    // service releases above do not use the store, and the HTTP and WS
    // servers are already closed, so no request reaches it afterwards.
    // Best-effort; never blocks exit.
    steps.backupStore();
}
