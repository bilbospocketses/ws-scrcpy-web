import type { ChildProcess, SpawnOptions } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';

/**
 * A fake adb that is a REAL child process, for tests of what AdbClient does
 * with one: pipes, exit codes, kill.
 *
 * It is a node script, and no single file is directly spawnable as a script on
 * Windows, Linux and macOS alike (a shebang means nothing to Windows, and node
 * refuses to spawn a `.cmd` without a shell). So the test file mocks
 * `child_process` with `withFakeAdb`, whose `spawn` runs a `.cjs` "binary" as
 * `node <script> ...args`. Everything else about the spawn is untouched:
 *
 *     vi.mock('child_process', async (importOriginal) => {
 *         const { withFakeAdb } = await import('./helpers/fakeAdb');
 *         return withFakeAdb(await importOriginal<typeof import('child_process')>());
 *     });
 *
 * The device serial picks the behavior (see the script), because a caller such
 * as ScreenshotApi fixes every other argument.
 */

/** A complete, valid 1x1 PNG: IHDR, IDAT and IEND, each with its real CRC. */
export const FAKE_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

const SCRIPT = `
const fs = require('fs');
const path = require('path');
if (process.argv[2] === 'start-server') process.exit(0);
const mode = process.argv[3];
const hang = () => setInterval(() => {}, 1000);

if (mode === 'ok') {
    process.stdout.write(Buffer.from('${FAKE_PNG.toString('hex')}', 'hex'));
} else if (mode === 'args') {
    process.stdout.write(JSON.stringify(process.argv.slice(2)));
} else if (mode === 'hang') {
    // Some output, then nothing, forever.
    process.stdout.write('x');
    hang();
} else if (mode === 'steps') {
    // One byte each time the test creates the next step-<n> file beside this
    // script: to stdout for an even step, to stderr for an odd one. Ends after
    // the step the test names 'last'.
    let step = 0;
    setInterval(() => {
        if (fs.existsSync(path.join(__dirname, 'last'))) process.exit(0);
        if (!fs.existsSync(path.join(__dirname, 'step-' + step))) return;
        (step % 2 === 0 ? process.stdout : process.stderr).write('x');
        step++;
    }, 5);
} else if (mode === 'flood') {
    // Never ends by itself.
    const chunk = Buffer.alloc(1024 * 1024);
    const pump = () => { while (process.stdout.write(chunk)); };
    process.stdout.on('drain', pump);
    pump();
} else if (mode === 'fail') {
    process.stdout.write('partial');
    process.stderr.write("error: device 'fail' not found");
    process.exitCode = 1;
}
`;

/** Every fake adb started, oldest first, `start-server` runs excluded. */
export const spawned: ChildProcess[] = [];

/** The options each of `spawned` was started with. */
export const spawnOptions: SpawnOptions[] = [];

/**
 * Error codes for the next spawns to fail with, the way node fails one when no
 * file descriptor is left: it returns a child with no pid and no streams, and
 * emits 'error' on it in the next tick.
 */
export const failNextSpawns: string[] = [];

function failedSpawn(command: string, code: string): ChildProcess {
    const child = Object.assign(new EventEmitter(), { kill: () => false });
    process.nextTick(() => {
        child.emit('error', Object.assign(new Error(`spawn ${command} ${code}`), { code }));
    });
    return child as unknown as ChildProcess;
}

/** Write the fake adb into `dir` and return the path to use as `adbPath`. */
export function writeFakeAdb(dir: string): string {
    const file = path.join(dir, 'fake-adb.cjs');
    fs.writeFileSync(file, SCRIPT);
    return file;
}

/** `child_process` with a `spawn` that can run the fake adb. */
export function withFakeAdb(actual: typeof import('child_process')): typeof import('child_process') {
    const spawn = (command: string, args: readonly string[], options: SpawnOptions) => {
        if (!command.endsWith('.cjs')) return actual.spawn(command, args, options);
        const failure = args[0] === 'start-server' ? undefined : failNextSpawns.shift();
        if (failure) return failedSpawn(command, failure);
        const child = actual.spawn(process.execPath, [command, ...args], options);
        if (args[0] !== 'start-server') {
            spawned.push(child);
            spawnOptions.push(options);
        }
        return child;
    };
    return { ...actual, spawn: spawn as unknown as typeof actual.spawn };
}

/**
 * Run `body`, then let pending ticks pass, and return every exception nothing
 * caught meanwhile. In production index.ts exits the server on the first one.
 */
export async function uncaughtDuring(body: () => Promise<void>): Promise<Error[]> {
    const uncaught: Error[] = [];
    const note = (err: Error): void => {
        uncaught.push(err);
    };
    process.on('uncaughtException', note);
    try {
        await body();
        await new Promise((resolve) => setImmediate(resolve));
    } finally {
        process.off('uncaughtException', note);
    }
    return uncaught;
}

/** Resolves when the operating system reports that the child has exited. */
export function exited(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => child.once('exit', () => resolve()));
}

/** afterEach: stop whatever a failed test left running, and forget them all. */
export async function stopFakeAdbs(): Promise<void> {
    spawnOptions.length = 0;
    failNextSpawns.length = 0;
    for (const child of spawned.splice(0)) {
        const gone = exited(child);
        // A child that never started has no pid and will never report an exit.
        if (child.pid === undefined) continue;
        child.kill('SIGKILL');
        await gone;
    }
}
