import type { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '../../../testSupport/waitFor';
import { DeviceTyper, inputTextCommand, MAX_PIECE_LENGTH } from '../DeviceTyper';

describe('inputTextCommand', () => {
    it('types plain text with one `input text`, quoted for the device shell', () => {
        expect(inputTextCommand('hello world')).toBe(`input text 'hello world'`);
        expect(inputTextCommand(`it's $HOME "x" \`y\` \\ ; rm * | & > <`)).toBe(
            `input text 'it'\\''s $HOME "x" \`y\` \\ ; rm * | & > <'`,
        );
        expect(inputTextCommand('one\n\ttwo')).toBe(`input text 'one\n\ttwo'`);
    });

    it('never lets `input` read %s as a space', () => {
        expect(inputTextCommand('100%sure')).toBe(`input text '100%' && input text 'sure'`);
        expect(inputTextCommand('%%s %s%s')).toBe(
            `input text '%%' && input text 's %' && input text 's%' && input text 's'`,
        );
        expect(inputTextCommand('100% sure')).toBe(`input text '100% sure'`);
    });

    it('writes an accented letter as its dead key and the letter, as scrcpy does', () => {
        expect(inputTextCommand('é')).toBe(`input text '\u0301e'`);
        expect(inputTextCommand('àÊñÜ')).toBe(`input text '\u0300a\u0302E\u0303n\u0308U'`);
        // One dead key, and a letter with a key of its own.
        expect(inputTextCommand('ḉ')).toBe(`input text '\u0301ç'`);
        expect(inputTextCommand('çÇß')).toBe(`input text 'çÇß'`);
    });

    it('names a display other than the main one', () => {
        expect(inputTextCommand('a%sb', { displayId: 2 })).toBe(`input -d 2 text 'a%' && input -d 2 text 'sb'`);
        expect(inputTextCommand('a', { displayId: 0 })).toBe(`input text 'a'`);
        expect(inputTextCommand('a', { displayId: Number.NaN })).toBe(`input text 'a'`);
    });

    it('goes round the `input` script of Android 5, which splits its arguments', () => {
        const direct = 'CLASSPATH=/system/framework/input.jar app_process /system/bin com.android.commands.input.Input';
        expect(inputTextCommand('a * b', { sdkInt: 22 })).toBe(`${direct} text 'a * b'`);
        expect(inputTextCommand('a * b', { sdkInt: 23 })).toBe(`input text 'a * b'`);
        // Not known.
        expect(inputTextCommand('a * b', { sdkInt: 0 })).toBe(`input text 'a * b'`);
    });
});

type FakeChild = ChildProcess & { command: string; killed: boolean };

/** Every `adb shell` this made, still running until the test ends it. */
function shells() {
    const children: FakeChild[] = [];
    return {
        children,
        spawn: (command: string): ChildProcess => {
            const child = Object.assign(new EventEmitter(), {
                command,
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                killed: false,
                kill() {
                    child.killed = true;
                    child.emit('close', null, 'SIGTERM');
                    return true;
                },
            }) as unknown as FakeChild;
            children.push(child);
            return child;
        },
    };
}

/** What the typers take for the time, in milliseconds. */
let clock = 0;
const typers: DeviceTyper[] = [];
function typer(serial: string, spawn: (command: string) => ChildProcess): DeviceTyper {
    const made = new DeviceTyper(serial, spawn, () => clock);
    typers.push(made);
    return made;
}

afterEach(() => {
    for (const made of typers.splice(0)) made.stop();
});

describe('DeviceTyper', () => {
    it('answers only when the device is through with the text, with the time it took', async () => {
        const { children, spawn } = shells();
        let isAnswered = false;
        const typed = typer('a', spawn)
            .type('hi')
            .finally(() => {
                isAnswered = true;
            });
        await waitFor(() => expect(children).toHaveLength(1));
        expect(children[0]!.command).toBe(`input text 'hi'`);
        clock += 1234;
        await new Promise((resolve) => setImmediate(resolve));
        expect(isAnswered).toBe(false);

        children[0]!.emit('close', 0, null);

        expect(await typed).toBe(1234);
    });

    it('types one piece at a time on a device, also for two viewers, and does not count the wait in line', async () => {
        const { children, spawn } = shells();
        const first = typer('a', spawn).type('one');
        const second = typer('a', spawn).type('two');
        const elsewhere = typer('b', spawn).type('three');
        await waitFor(() => expect(children).toHaveLength(2));
        expect(children.map((c) => c.command)).toEqual([`input text 'one'`, `input text 'three'`]);
        clock += 3000;

        children[0]!.emit('close', 0, null);
        await waitFor(() => expect(children).toHaveLength(3));
        expect(children[2]!.command).toBe(`input text 'two'`);
        clock += 500;
        children[2]!.emit('close', 0, null);
        children[1]!.emit('close', 0, null);

        expect(await Promise.all([first, second, elsewhere])).toEqual([3000, 500, 3500]);
    });

    it.each([
        ['an exit code', '', 1],
        ['an exception of `input` on Android 12 and later', "Exception occurred while executing 'text':\n\tat x", 255],
        ['one on Android 6, where adb passes no exit code on', 'java.lang.NullPointerException: x\n\tat y', 0],
        ['adb itself', "adb: error: device 'a' not found", 1],
        ['wrong arguments', 'Error: Invalid arguments for command: text', 0],
    ])('fails on %s, and lets the next piece through', async (_name, output, code) => {
        const { children, spawn } = shells();
        const own = typer('a', spawn);
        const typed = own.type('secret');
        await waitFor(() => expect(children).toHaveLength(1));
        children[0]!.stderr!.emit('data', Buffer.from(output));
        children[0]!.emit('close', code, null);
        const error = await typed.then(
            () => undefined,
            (reason: Error) => reason,
        );
        expect(error).toBeInstanceOf(Error);
        expect(error!.message).toContain('the device did not take it');
        expect(error!.message).toContain(output.split('\n')[0]);
        expect(error!.message).not.toContain('\n');
        expect(error!.message).not.toContain('secret');

        const next = own.type('x');
        await waitFor(() => expect(children).toHaveLength(2));
        children[1]!.emit('close', 0, null);
        await next;
    });

    it('does not take a warning of the linker for a failure', async () => {
        const { children, spawn } = shells();
        const typed = typer('a', spawn).type('x');
        await waitFor(() => expect(children).toHaveLength(1));
        children[0]!.stderr!.emit('data', Buffer.from('WARNING: linker: libhoudini.so has text relocations.\n'));
        children[0]!.emit('close', 0, null);
        await typed;
    });

    it('fails when adb cannot be started, whichever way it says so', async () => {
        const throwing = typer('a', () => {
            throw new Error('invalid adb serial');
        });
        await expect(throwing.type('x')).rejects.toThrow('the device did not take it');

        const { children, spawn } = shells();
        const typed = typer('a', spawn).type('x');
        await waitFor(() => expect(children).toHaveLength(1));
        children[0]!.emit('error', new Error('spawn adb ENOENT'));
        await expect(typed).rejects.toThrow('the device did not take it');
    });

    it('ends with its stream: the running piece is cut off, the waiting one never starts', async () => {
        const { children, spawn } = shells();
        const own = typer('a', spawn);
        const other = typer('a', spawn);
        const running = own.type('one');
        const waiting = own.type('two');
        const others = other.type('three');
        const failures = Promise.allSettled([running, waiting]);
        await waitFor(() => expect(children).toHaveLength(1));

        own.stop();

        expect(children[0]!.killed).toBe(true);
        expect((await failures).map((result) => result.status)).toEqual(['rejected', 'rejected']);
        await waitFor(() => expect(children).toHaveLength(2));
        expect(children[1]!.command, "another viewer's text goes on").toBe(`input text 'three'`);
        children[1]!.emit('close', 0, null);
        await others;
        await expect(own.type('late')).rejects.toThrow();
        expect(children).toHaveLength(2);
    });

    it.each([
        ['nothing', ''],
        ['more than one piece', 'a'.repeat(MAX_PIECE_LENGTH + 1)],
        ['no text', 7],
        ['a NUL, which would end the command', 'a\0b'],
    ])('refuses %s', async (_name, text) => {
        const { children, spawn } = shells();
        await expect(typer('a', spawn).type(text)).rejects.toThrow('not a piece of text');
        expect(children).toHaveLength(0);
    });
});
