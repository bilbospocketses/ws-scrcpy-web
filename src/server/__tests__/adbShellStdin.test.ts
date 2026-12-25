import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What this machine's process list shows of a text that is typed on a device: the arguments adb is started with. */

const h = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('child_process', async (importOriginal) => ({
    ...(await importOriginal<typeof import('child_process')>()),
    spawn: h.spawn,
}));

import { AdbClient } from '../AdbClient';
import { DeviceTyper } from '../goog-device/DeviceTyper';

const PASSWORD = 'correct Horse 7 battery';

/** The arguments and options adb is started with to type PASSWORD, and what it gets on its standard input. */
async function start(sdkInt: number) {
    const child = Object.assign(new EventEmitter(), {
        pid: 4242,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => true,
    });
    h.spawn.mockReturnValue(child);
    const adb = new AdbClient('/deps/adb');
    const typer = new DeviceTyper(`device-${sdkInt}`, (command, stdin) =>
        adb.shellSpawn(`device-${sdkInt}`, command, stdin),
    );
    const typed = typer.type(PASSWORD, { sdkInt });
    const [file, args, options] = h.spawn.mock.calls[0]!;
    child.emit('close', 0, null);
    await typed;
    return { file, args, options, child };
}

beforeEach(() => h.spawn.mockReset());

describe('adb, started to type a text', () => {
    it('has only fixed words on its command line from Android 7 on, and the text on its standard input', async () => {
        const { file, args, options, child } = await start(24);
        expect(file).toBe('/deps/adb');
        expect(args).toEqual(['-s', 'device-24', 'shell', 'exec sh']);
        expect(options).toEqual({ stdio: ['pipe', 'pipe', 'pipe'], cwd: '/deps', windowsHide: true });
        expect(JSON.stringify(h.spawn.mock.calls)).not.toContain('Horse');
        expect(child.stdin.writableEnded, 'the shell ends when its input does').toBe(true);
        expect(child.stdin.read().toString()).toBe(`{ input text '${PASSWORD}'\n} </dev/null\n`);
    });

    it('has the text on it before that, as the guide says', async () => {
        const { args, options, child } = await start(23);
        expect(args).toEqual(['-s', 'device-23', 'shell', `input text '${PASSWORD}'`]);
        expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe']);
        expect(child.stdin.read()).toBeNull();
    });
});
