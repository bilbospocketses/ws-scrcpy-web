import type { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceTyper, HOLD_MS, inputTextCommand, MAX_PIECE_LENGTH } from '../DeviceTyper';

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

/** Android 13, whose shell takes the command on its standard input. */
const NEW = { sdkInt: 33 };
/** Android 6, whose shell gets it as an argument. */
const OLD = { sdkInt: 23 };

type FakeChild = ChildProcess & { command: string; script?: string; killed: boolean };

/** Every `adb shell` this made, running until the test ends it. A kill ends none of them by itself. */
function shells() {
    const children: FakeChild[] = [];
    return {
        children,
        spawn: (command: string, stdin: 'ignore' | 'pipe'): ChildProcess => {
            const child = Object.assign(new EventEmitter(), {
                command,
                script: undefined as string | undefined,
                stdin:
                    stdin === 'pipe'
                        ? Object.assign(new EventEmitter(), {
                              end(data: string) {
                                  child.script = data;
                              },
                          })
                        : null,
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                killed: false,
                kill() {
                    child.killed = true;
                    return true;
                },
            }) as unknown as FakeChild;
            children.push(child);
            return child;
        },
    };
}

/** What a child was told to type, whichever way it was told. */
const told = (child: FakeChild | undefined) => child?.script ?? child?.command;
const script = (text: string) => `{ input text '${text}'\n} </dev/null\n`;

/** What the typers take for the time, in milliseconds. */
let clock = 0;
/** Lets that much time pass, for the typers and for their timers. */
async function pass(ms: number): Promise<void> {
    clock += ms;
    await vi.advanceTimersByTimeAsync(ms);
}
const typers: DeviceTyper[] = [];
function typer(serial: string, spawn: (command: string, stdin: 'ignore' | 'pipe') => ChildProcess): DeviceTyper {
    const made = new DeviceTyper(serial, spawn, () => clock);
    typers.push(made);
    return made;
}
/** Whether a promise has been settled, and how. */
function outcome(promise: Promise<unknown>) {
    const state: { value?: unknown; error?: Error } = {};
    promise.then(
        (value) => {
            state.value = value;
        },
        (error: Error) => {
            state.error = error;
        },
    );
    return state;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
    for (const made of typers.splice(0)) made.stop();
    await pass(HOLD_MS);
    vi.useRealTimers();
});

describe('DeviceTyper', () => {
    it('answers only when the device is through with the text, with the time it took', async () => {
        const { children, spawn } = shells();
        const typed = outcome(typer('a', spawn).type('hi', NEW));
        expect(children).toHaveLength(1);
        expect(told(children[0])).toBe(script('hi'));
        await pass(1234);
        expect(typed).toEqual({});

        children[0]!.emit('close', 0, null);
        await pass(0);

        expect(typed).toEqual({ value: 1234 });
    });

    it('gives the text to the standard input of the shell from Android 7 on', () => {
        const { children, spawn } = shells();
        outcome(typer('a', spawn).type("it's", { sdkInt: 24 }));
        expect(children[0]!.command).toBe('exec sh');
        expect(children[0]!.script).toBe(`{ input text 'it'\\''s'\n} </dev/null\n`);
    });

    it('gives it as an argument before that, where standard input would be echoed', () => {
        const { children, spawn } = shells();
        outcome(typer('a', spawn).type('hi', OLD));
        expect(children[0]!.command).toBe(`input text 'hi'`);
        expect(children[0]!.stdin).toBeNull();
    });

    it.each([0, Number.NaN])('takes nothing while the Android version is not known: %s', async (sdkInt) => {
        const { children, spawn } = shells();
        await expect(typer('a', spawn).type('hi', { sdkInt })).rejects.toThrow('version of the device is not known');
        expect(children).toHaveLength(0);
    });

    it('types one piece at a time on a device, also for two viewers, and does not count the wait in line', async () => {
        const { children, spawn } = shells();
        const first = typer('a', spawn).type('one', NEW);
        const second = typer('a', spawn).type('two', NEW);
        const elsewhere = typer('b', spawn).type('three', NEW);
        expect(children.map(told)).toEqual([script('one'), script('three')]);
        await pass(3000);

        children[0]!.emit('close', 0, null);
        expect(children).toHaveLength(3);
        expect(told(children[2])).toBe(script('two'));
        await pass(500);
        children[2]!.emit('close', 0, null);
        children[1]!.emit('close', 0, null);

        expect(await Promise.all([first, second, elsewhere])).toEqual([3000, 500, 3500]);
    });

    it.each([
        ['an exit code', '', 1, 'exit code 1'],
        ['an exception of `input` on Android 12 and later', 'Exception while executing secret', 255, 'exit code 255'],
        [
            'one on Android 6, where adb passes no exit code on',
            'x.NullPointerException: secret',
            0,
            'reported an error',
        ],
        ['adb itself', "adb: error: device 'secret' not found", 1, 'exit code 1'],
        ['wrong arguments', 'Error: Invalid arguments for command: secret', 0, 'reported an error'],
        ['adb cut off', 'secret', null, 'adb was cut off'],
    ])('fails on %s, without a word of what it printed', async (_name, output, code, reason) => {
        const { children, spawn } = shells();
        const own = typer('a', spawn);
        const typed = outcome(own.type('secret', NEW));
        children[0]!.stdout!.emit('data', Buffer.from(output));
        children[0]!.stderr!.emit('data', Buffer.from(output));
        children[0]!.emit('close', code, null);
        await pass(0);
        expect(typed.error?.message).toBe(
            `the device did not take it (${reason === 'reported an error' ? 'it ' : ''}${reason})`,
        );

        // The device may be typing on, so the next piece waits; then it goes through.
        const next = own.type('x', NEW);
        await pass(HOLD_MS - 1);
        expect(children).toHaveLength(1);
        await pass(1);
        expect(children).toHaveLength(2);
        children[1]!.emit('close', 0, null);
        await next;
    });

    it('does not take a warning of the linker for a failure', async () => {
        const { children, spawn } = shells();
        const typed = typer('a', spawn).type('x', NEW);
        children[0]!.stderr!.emit('data', Buffer.from('WARNING: linker: libhoudini.so has text relocations.\n'));
        children[0]!.emit('close', 0, null);
        await typed;
    });

    it('survives adb closing its input, and does not call the text typed', async () => {
        const { children, spawn } = shells();
        const typed = outcome(typer('a', spawn).type('secret', NEW));
        // Without a listener this throws, which is what ends the server.
        expect(() => children[0]!.stdin!.emit('error', new Error('write EPIPE secret'))).not.toThrow();
        children[0]!.emit('close', 0, null);
        await pass(0);
        expect(typed.error?.message).toBe('the device did not take it (adb was cut off)');
    });

    it('fails when adb cannot be started, whichever way it says so, and holds nobody up', async () => {
        const throwing = typer('a', () => {
            throw new Error("invalid adb serial, args: input text 'secret'");
        });
        const reason = 'the device did not take it (adb could not be started)';
        const thrown = outcome(throwing.type('secret', OLD));
        await pass(0);
        expect(thrown.error?.message).toBe(reason);

        const { children, spawn } = shells();
        const typed = outcome(typer('a', spawn).type('secret', OLD));
        expect(children, 'the failed start holds no line').toHaveLength(1);
        const next = outcome(typer('a', spawn).type('next', NEW));
        children[0]!.emit('error', new Error("spawn adb shell input text 'secret' ENOENT"));
        await pass(0);
        expect(typed.error?.message).toBe(reason);
        expect(children, 'nothing has reached the device, so the next one starts at once').toHaveLength(2);
        // Node may report the end of the process that never was as well.
        children[0]!.emit('close', -2, null);
        children[1]!.emit('close', 0, null);
        await pass(0);
        expect(next).toEqual({ value: 0 });
    });

    it('keeps the line for ten seconds when the error is a kill that failed', async () => {
        const { children, spawn } = shells();
        const own = typer('a', spawn);
        outcome(own.type('one', NEW));
        outcome(typer('a', spawn).type('two', NEW));
        own.cancel();
        children[0]!.emit('error', new Error('kill EPERM'));
        await pass(HOLD_MS - 1);
        expect(children).toHaveLength(1);
        await pass(1);
        expect(children).toHaveLength(2);
    });

    describe('a cancel', () => {
        it('settles at once although the child never ends, and holds the line for ten seconds from its start', async () => {
            const { children, spawn } = shells();
            const own = typer('a', spawn);
            const typed = outcome(own.type('one', NEW));
            const others = outcome(typer('a', spawn).type('two', NEW));
            await pass(4000);

            own.cancel();
            await pass(0);

            expect(children[0]!.killed).toBe(true);
            expect(typed.error?.message).toBe('stopped');
            // No exit and no close event, ever. The device may be typing until ten seconds after the start.
            await pass(HOLD_MS - 4000 - 1);
            expect(children).toHaveLength(1);
            await pass(1);
            expect(told(children[1])).toBe(script('two'));
            children[1]!.emit('close', 0, null);
            await pass(0);
            expect(others).toEqual({ value: 0 });
        });

        it('holds the line even when the child does end', async () => {
            const { children, spawn } = shells();
            const own = typer('a', spawn);
            outcome(own.type('one', NEW));
            outcome(typer('a', spawn).type('two', NEW));
            own.cancel();
            children[0]!.emit('close', null, 'SIGKILL');
            await pass(HOLD_MS - 1);
            expect(children).toHaveLength(1);
            await pass(1);
            expect(children).toHaveLength(2);
        });

        it('frees the line at once when the piece began long ago', async () => {
            const { children, spawn } = shells();
            const own = typer('a', spawn);
            outcome(own.type('one', NEW));
            outcome(typer('a', spawn).type('two', NEW));
            await pass(HOLD_MS + 5000);
            expect(children, 'no time limit on a piece that goes on').toHaveLength(1);
            expect(children[0]!.killed).toBe(false);
            own.cancel();
            await pass(0);
            expect(children).toHaveLength(2);
        });

        it("drops a piece that waits behind another viewer's, and leaves that one alone", async () => {
            const { children, spawn } = shells();
            const others = outcome(typer('a', spawn).type('theirs', NEW));
            const own = typer('a', spawn);
            const waiting = outcome(own.type('mine', NEW));
            const last = typer('a', spawn).type('last', NEW);

            own.cancel();
            await pass(0);

            expect(waiting.error?.message).toBe('stopped');
            expect(children[0]!.killed).toBe(false);
            children[0]!.emit('close', 0, null);
            await pass(0);
            expect(others).toEqual({ value: 0 });
            expect(children.map(told)).toEqual([script('theirs'), script('last')]);
            children[1]!.emit('close', 0, null);
            await last;
        });

        it('is not the end: the next piece is typed after the hold', async () => {
            const { children, spawn } = shells();
            const own = typer('a', spawn);
            outcome(own.type('one', NEW));
            own.cancel();
            own.cancel();
            const next = own.type('two', NEW);
            await pass(HOLD_MS);
            children[1]!.emit('close', 0, null);
            await next;
        });
    });

    it('ends with its stream as with a cancel, and takes nothing more', async () => {
        const { children, spawn } = shells();
        const own = typer('a', spawn);
        const running = outcome(own.type('one', NEW));
        const waiting = outcome(own.type('two', NEW));
        const others = typer('a', spawn).type('three', NEW);

        own.stop();
        await pass(0);

        expect(children[0]!.killed).toBe(true);
        expect([running.error, waiting.error]).toEqual([expect.any(Error), expect.any(Error)]);
        await pass(HOLD_MS);
        expect(children).toHaveLength(2);
        expect(told(children[1]), "another viewer's text goes on").toBe(script('three'));
        children[1]!.emit('close', 0, null);
        await others;
        await expect(own.type('late', NEW)).rejects.toThrow();
        expect(children).toHaveLength(2);
    });

    it('says whether the device is busy, whoever types on it', async () => {
        const { children, spawn } = shells();
        const own = typer('a', spawn);
        const other = typer('a', spawn);
        expect(own.isBusy()).toBe(false);
        outcome(other.type('one', NEW));
        expect([own.isBusy(), other.isBusy(), typer('b', spawn).isBusy()]).toEqual([true, true, false]);
        children[0]!.emit('close', 0, null);
        expect(own.isBusy()).toBe(false);

        outcome(other.type('two', NEW));
        other.stop();
        await pass(HOLD_MS - 1);
        expect(own.isBusy(), 'the device may still be typing').toBe(true);
        await pass(1);
        expect(own.isBusy()).toBe(false);
    });

    it.each([
        ['nothing', ''],
        ['more than one piece', 'a'.repeat(MAX_PIECE_LENGTH + 1)],
        ['no text', 7],
        ['a NUL, which would end the command', 'a\0b'],
    ])('refuses %s', async (_name, text) => {
        const { children, spawn } = shells();
        await expect(typer('a', spawn).type(text, NEW)).rejects.toThrow('not a piece of text');
        expect(children).toHaveLength(0);
    });
});
