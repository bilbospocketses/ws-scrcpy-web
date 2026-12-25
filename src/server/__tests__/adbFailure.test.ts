import { execFile } from 'child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdbClient } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import { adbFailureReason } from '../adbFailure';

// execFile itself is mocked, not `AdbClient.exec`, so the test sees the error
// that a real failed command gives.
vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    return { ...actual, execFile: vi.fn() };
});

const ADB = '/srv/secret-place/adb';

type Callback = (error: Error) => void;

/** The reason given for `ls` on a device where adb fails like this. */
async function reasonOf(fields: Record<string, unknown>): Promise<string> {
    vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
        const command = `${ADB} ${(args[1] as string[]).join(' ')}`;
        const error = new Error(`Command failed: ${command}\n${(fields['stderr'] as string) ?? ''}`);
        (args.at(-1) as Callback)(Object.assign(error, { stdout: '', stderr: '' }, fields));
    }) as unknown as typeof execFile);
    const error = await new AdbClient(ADB).shellRaw('serial-1', 'ls -1a /data').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    return adbFailureReason(error);
}

beforeEach(() => {
    vi.spyOn(AdbDaemonManager.getInstance(ADB), 'ensureReady').mockResolvedValue();
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(execFile).mockReset();
});

describe('adbFailureReason', () => {
    it.each<[string, Record<string, unknown>, string]>([
        [
            "the device's own words",
            { code: 1, stderr: 'ls: /data: Permission denied\n' },
            'ls: /data: Permission denied',
        ],
        [
            'adb’s own words',
            { code: 1, stderr: "adb: device 'serial-1' not found\r\n" },
            "adb: device 'serial-1' not found",
        ],
        [
            'the first words that are about the command, not about starting adb',
            { code: 1, stderr: '* daemon not running; starting now\n* daemon started\nerror: closed\nTry again\n' },
            'error: closed',
        ],
        ['that it took too long', { killed: true, signal: 'SIGKILL', code: null }, 'the device did not answer in time'],
        ['that adb did not start', { code: 'ENOENT' }, 'adb could not be started'],
        ['that there is none', { code: 1 }, 'adb gave no reason'],
        [
            'a push without the file it was sent from',
            {
                code: 1,
                stderr: "adb: error: failed to copy '/tmp/adb_push_2_17' to '/system/x': remote couldn't create file: Read-only file system\n",
            },
            "remote couldn't create file: Read-only file system",
        ],
    ])('gives %s', async (_what, fields, reason) => {
        const given = await reasonOf(fields);
        expect(given).toBe(reason);
        expect(given).not.toContain('secret-place');
        expect(given).not.toContain('ls -1a');
    });

    it('gives the message of an error that is not about a command', () => {
        expect(adbFailureReason(new Error('stdout maxBuffer length exceeded'))).toBe(
            'stdout maxBuffer length exceeded',
        );
        expect(adbFailureReason(new Error(`Command failed: ${ADB} -s x exec-out cat`))).toBe('adb gave no reason');
        expect(adbFailureReason('odd')).toBe('odd');
    });
});
