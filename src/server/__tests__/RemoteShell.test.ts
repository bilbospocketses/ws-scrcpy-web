import { describe, expect, it, vi } from 'vitest';
import type WS from 'ws';
import { buildShellEnv, RemoteShell } from '../goog-device/mw/RemoteShell';

// #29 — the device-shell PTY must NOT inherit the server's full process.env
// (which may carry app/user secrets). buildShellEnv allowlists only the OS +
// adb + terminal essentials.
describe('buildShellEnv (#29)', () => {
    it('keeps OS/terminal essentials but drops arbitrary (potentially secret) env vars', () => {
        const env = buildShellEnv({
            PATH: '/usr/bin:/bin',
            SECRET_TOKEN: 'super-secret',
            AWS_SECRET_ACCESS_KEY: 'leak-me',
            WS_SCRCPY_INTERNAL: 'x',
        });
        expect(env['PATH']).toBe('/usr/bin:/bin');
        expect(env['TERM']).toBe('xterm-256color');
        expect(env['COLORTERM']).toBe('truecolor');
        // The whole point of #29: arbitrary env (secrets) must not pass through.
        expect(env['SECRET_TOKEN']).toBeUndefined();
        expect(env['AWS_SECRET_ACCESS_KEY']).toBeUndefined();
        expect(env['WS_SCRCPY_INTERNAL']).toBeUndefined();
    });
});

interface FakeTerm {
    write: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
}

/** Exposes the protected message handler and lets a test start the terminal without node-pty. */
class TestRemoteShell extends RemoteShell {
    constructor() {
        super({ addEventListener: vi.fn(), send: vi.fn(), close: vi.fn() } as unknown as WS);
    }

    start(term: FakeTerm): void {
        Object.assign(this, { initialized: true, term });
    }

    receive(data: string): void {
        this.onSocketMessage({ data } as WS.MessageEvent);
    }
}

describe('RemoteShell.onSocketMessage after start', () => {
    it('writes raw keystrokes to the terminal', () => {
        const shell = new TestRemoteShell();
        const term = { write: vi.fn(), resize: vi.fn() };
        shell.start(term);

        shell.receive('ls -la\r');

        expect(term.write).toHaveBeenCalledWith('ls -la\r');
    });

    it('handles a resize control message instead of typing it into the shell', () => {
        const shell = new TestRemoteShell();
        const term = { write: vi.fn(), resize: vi.fn() };
        shell.start(term);

        shell.receive(JSON.stringify({ id: 1, type: 'shell', data: { type: 'resize', rows: 31, cols: 114 } }));

        expect(term.resize).toHaveBeenCalledWith(114, 31);
        expect(term.write, 'the JSON must not be echoed by the device shell').not.toHaveBeenCalled();
    });

    it('still types JSON-looking input that is not a shell control message', () => {
        const shell = new TestRemoteShell();
        const term = { write: vi.fn(), resize: vi.fn() };
        shell.start(term);

        shell.receive('{"a":1}\r');
        shell.receive('{');

        expect(term.write).toHaveBeenNthCalledWith(1, '{"a":1}\r');
        expect(term.write).toHaveBeenNthCalledWith(2, '{');
        expect(term.resize).not.toHaveBeenCalled();
    });
});
