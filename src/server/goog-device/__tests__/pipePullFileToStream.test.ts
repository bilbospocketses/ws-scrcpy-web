import { execFile } from 'child_process';
import { describe, expect, it, vi } from 'vitest';

vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    return { ...actual, execFile: vi.fn() };
});

vi.mock('../../AdbClient', () => ({ AdbClient: class {} }));

vi.mock('../../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb' }) },
}));

import { AdbUtils } from '../AdbUtils';

describe('AdbUtils.pipePullFileToStream', () => {
    // The flag does nothing off Windows, so what node is asked for is all there is to check.
    it('sends the file, and asks for no console window on Windows', async () => {
        vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
            const done = args[args.length - 1] as (err: Error | null, out: { stdout: Buffer }) => void;
            done(null, { stdout: Buffer.from('content') });
        }) as unknown as typeof execFile);
        const stream = { send: vi.fn(), close: vi.fn() };

        await AdbUtils.pipePullFileToStream('device-1', '/sdcard/a.txt', stream as never);

        expect(stream.send.mock.calls.map(([sent]) => String(sent))).toEqual(['DATAcontent', 'DONE']);
        const [file, args, options] = vi.mocked(execFile).mock.calls[0]!;
        expect([file, args]).toEqual(['adb', ['-s', 'device-1', 'exec-out', "cat '/sdcard/a.txt'"]]);
        expect(options).toMatchObject({ windowsHide: true });
    });
});
