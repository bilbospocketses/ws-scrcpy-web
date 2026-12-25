// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandControlMessage, FilePushState } from '../../../app/controlMessage/CommandControlMessage';
import { FilePushResponseStatus } from '../../../app/googDevice/filePush/FilePushResponseStatus';
import { waitFor } from '../../../testSupport/waitFor';

const { push, shell } = vi.hoisted(() => ({ push: vi.fn(), shell: vi.fn() }));

vi.mock('../../AdbClient', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../AdbClient')>()),
    AdbClient: class {
        push = push;
        shell = shell;
    },
}));
vi.mock('../../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb' }) },
}));

import { FilePushReader } from '../filePush/FilePushReader';

/** Upload a small file to this path; the code and reason the server closed with, if it refused. */
async function upload(fileName: string): Promise<{ code: number; reason: string } | 'done'> {
    let id = 0;
    let answers = 0;
    let closed: { code: number; reason: string } | undefined;
    const channel = Object.assign(new EventTarget(), {
        readyState: 1,
        CLOSING: 2,
        CLOSED: 3,
        send: (data: Buffer) => {
            answers++;
            if (data.readInt8(2) === FilePushResponseStatus.NEW_PUSH_ID) id = data.readInt16BE(0);
        },
        close: (code = 1000, reason = '') => {
            closed ??= { code, reason };
        },
    });
    FilePushReader.handle('serial-1', channel as unknown as WebSocket);
    const steps = [
        { state: FilePushState.NEW },
        { state: FilePushState.START, fileName, fileSize: 5 },
        { state: FilePushState.APPEND, chunk: new TextEncoder().encode('hello') },
        { state: FilePushState.FINISH },
    ];
    for (const step of steps) {
        const before = answers;
        const data = CommandControlMessage.createPushFileCommand({ id, ...step }).toUint8Array();
        channel.dispatchEvent(new MessageEvent('message', { data }));
        await waitFor(() => expect(answers > before || closed !== undefined).toBe(true), { interval: 1 });
    }
    return closed && closed.code !== 1000 ? closed : 'done';
}

beforeEach(() => {
    push.mockReset().mockResolvedValue(undefined);
    shell.mockReset().mockResolvedValue('');
});

describe('an upload goes to the name the user sees, or nowhere', () => {
    it('is pushed to its path', async () => {
        await expect(upload('/sdcard/a.txt')).resolves.toBe('done');
        expect(push).toHaveBeenCalledWith('serial-1', expect.any(String), '/sdcard/a.txt');
    });

    it('is refused where a folder, or a link to one, has its name: adb would put it inside, under another name', async () => {
        shell.mockImplementation(async (_serial: string, command: string) =>
            command.includes("[ -d '/sdcard/docs' ]") ? 'folder' : '',
        );
        await expect(upload('/sdcard/docs')).resolves.toEqual({
            code: 4000 - FilePushResponseStatus.ERROR_FAILED_TO_CREATE,
            reason: 'a folder has this name',
        });
        expect(push).not.toHaveBeenCalled();
    });

    it("says the device's reason for a push that failed", async () => {
        const stderr =
            "adb: error: failed to copy '/tmp/adb_push_1' to '/system/a': remote couldn't create file: Read-only file system\n";
        push.mockRejectedValue(Object.assign(new Error(`Command failed: /srv/adb push\n${stderr}`), { stderr }));
        await expect(upload('/system/a')).resolves.toEqual({
            code: 4000 - FilePushResponseStatus.ERROR_OTHER,
            reason: "remote couldn't create file: Read-only file system",
        });
    });
});
