// @vitest-environment node

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandControlMessage, FilePushState } from '../../../app/controlMessage/CommandControlMessage';
import { FilePushResponseStatus } from '../../../app/googDevice/filePush/FilePushResponseStatus';
import { waitFor } from '../../../testSupport/waitFor';

const { push, shell } = vi.hoisted(() => ({ push: vi.fn(), shell: vi.fn() }));

vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return {
        ...actual,
        createWriteStream: vi.fn(actual.createWriteStream),
        unlinkSync: vi.fn(actual.unlinkSync),
    };
});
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

import { createWriteStream, unlinkSync } from 'fs';
import { FilePushReader } from '../filePush/FilePushReader';

type Written = (error: Error | null, bytes?: number) => void;
type Write = (fd: number, data: Buffer, at: number, length: number, position: number | null, done: Written) => void;

const { NEW, START, APPEND, FINISH } = FilePushState;
const NO_SPACE = 4000 - FilePushResponseStatus.ERROR_NO_SPACE;
const FAILED_TO_WRITE = 4000 - FilePushResponseStatus.ERROR_FAILED_TO_WRITE;
const full = (): Error => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
const piece = (letter: string): Uint8Array => new TextEncoder().encode(letter.repeat(1000));
const until = (check: () => void): Promise<void> => waitFor(check, { interval: 1 });

let dir = '';
let realCreate: typeof fs.createWriteStream;

/** One upload, seen from the browser: what the server says to it, in order. */
class Upload {
    readonly said: (string | { code: number; reason: string })[] = [];
    private id = 0;
    readonly channel = Object.assign(new EventTarget(), {
        readyState: 1,
        CLOSING: 2,
        CLOSED: 3,
        send: (data: Buffer) => {
            const isNew = data.readInt8(2) === FilePushResponseStatus.NEW_PUSH_ID;
            if (isNew) this.id = data.readInt16BE(0);
            this.said.push(isNew ? 'new' : `${data.readInt8(2)}`);
        },
        close: (code = 1000, reason = '') => {
            this.channel.readyState = 3;
            this.said.push({ code, reason });
        },
    });

    constructor() {
        FilePushReader.handle('serial-1', this.channel as unknown as WebSocket);
        this.say({ state: NEW });
    }
    say(step: object): void {
        const message = CommandControlMessage.createPushFileCommand({ id: this.id, ...step } as never);
        this.channel.dispatchEvent(new MessageEvent('message', { data: message.toUint8Array() }));
    }
    start(name = '/sdcard/a.txt'): void {
        this.say({ state: START, fileName: name, fileSize: 2000 });
    }
    answers(count: number): Promise<void> {
        return until(() => expect(this.said.length).toBeGreaterThanOrEqual(count));
    }
    /** As the browser does it: each step after the answer to the one before. */
    async whole(): Promise<void> {
        const steps = [
            () => this.start(),
            ...['a', 'b'].map((l) => () => this.say({ state: APPEND, chunk: piece(l) })),
        ];
        for (const step of [...steps, () => this.say({ state: FINISH })]) {
            const before = this.said.length;
            step();
            await this.answers(before + 1);
        }
    }
}

/** The next temporary file writes through this. */
function writing(write: Write): void {
    vi.mocked(createWriteStream).mockImplementationOnce((file) =>
        realCreate(file, { fs: { open: fs.open, close: fs.close, write } } as never),
    );
}
/** Every write but the first `good` fails; how often it was asked to. */
function fillingUp(good: number): () => number {
    let count = 0;
    writing((fd, data, at, length, position, done) => {
        if (++count > good) setImmediate(() => done(full()));
        else fs.write(fd, data, at, length, position, done);
    });
    return () => count;
}
const temps = (): string[] => fs.readdirSync(dir).filter((name) => name.startsWith('adb_push_'));
/** The server is still there for the next one, and what it pushes is whole. */
async function nextOneWorks(): Promise<void> {
    push.mockReset().mockImplementation(async (_serial, file) => {
        expect(fs.readFileSync(file, 'utf8')).toBe('a'.repeat(1000) + 'b'.repeat(1000));
    });
    const next = new Upload();
    await next.whole();
    expect(next.said.slice(0, 5)).toEqual(['new', '0', '0', '0', '0']);
    expect(push).toHaveBeenCalledTimes(1);
    await until(() => expect(temps()).toEqual([]));
}

beforeEach(async () => {
    realCreate = (await vi.importActual<typeof import('fs')>('fs')).createWriteStream;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wspush-'));
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, dir);
    vi.mocked(unlinkSync).mockClear();
    push.mockReset().mockResolvedValue(undefined);
    shell.mockReset().mockResolvedValue('');
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('a temporary file that cannot be made', () => {
    it('is one failed upload with its reason, not the end of the server', async () => {
        vi.mocked(createWriteStream).mockImplementationOnce(() => realCreate(path.join(dir, 'gone', 'adb_push_x')));
        const upload = new Upload();
        upload.start();
        await upload.answers(2);
        expect(upload.said).toEqual([
            'new',
            { code: FAILED_TO_WRITE, reason: 'the server could not store the file: no such file or directory' },
        ]);
        expect(push).not.toHaveBeenCalled();
        await nextOneWorks();
        expect(upload.said).toHaveLength(2);
    });

    it('is one failure too when pieces came without waiting for the answer', async () => {
        vi.mocked(createWriteStream).mockImplementationOnce(() => realCreate(path.join(dir, 'gone', 'adb_push_x')));
        const upload = new Upload();
        upload.start();
        upload.say({ state: APPEND, chunk: piece('a') });
        upload.say({ state: APPEND, chunk: piece('b') });
        upload.say({ state: FINISH });
        await upload.answers(2);
        await nextOneWorks();
        expect(upload.said).toEqual([
            'new',
            { code: FAILED_TO_WRITE, reason: expect.stringContaining('no such file') },
        ]);
    });
});

describe('a temporary file that cannot be written on', () => {
    const FULL = { code: NO_SPACE, reason: 'the server could not store the file: no space left on device' };

    it('fails the upload at that piece, with its reason', async () => {
        fillingUp(1);
        const upload = new Upload();
        upload.start();
        await upload.answers(2);
        upload.say({ state: APPEND, chunk: piece('a') });
        await upload.answers(3);
        upload.say({ state: APPEND, chunk: piece('b') });
        await upload.answers(4);
        expect(upload.said).toEqual(['new', '0', '0', FULL]);
        await until(() => expect(temps()).toEqual([]));
        expect(push).not.toHaveBeenCalled();
        await nextOneWorks();
        expect(upload.said).toHaveLength(4);
    });

    it('is never pushed, though the end was asked for before the failure was known', async () => {
        const writes = fillingUp(1);
        const upload = new Upload();
        upload.start();
        upload.say({ state: APPEND, chunk: piece('a') });
        upload.say({ state: APPEND, chunk: piece('b') });
        upload.say({ state: FINISH });
        await until(() => expect(writes()).toBe(2));
        await until(() => expect(upload.said.at(-1)).toEqual(FULL));
        await until(() => expect(temps()).toEqual([]));
        await nextOneWorks();
        expect(push).toHaveBeenCalledTimes(1); // the next one's
        expect(upload.said.filter((s) => typeof s === 'object')).toEqual([FULL]);
    });

    it('leaves an upload beside it alone', async () => {
        const beside = new Upload();
        beside.start();
        await beside.answers(2);
        fillingUp(0);
        const upload = new Upload();
        upload.start();
        await upload.answers(2);
        upload.say({ state: APPEND, chunk: piece('x') });
        await upload.answers(3);
        expect(upload.said).toEqual(['new', '0', FULL]);
        beside.say({ state: APPEND, chunk: piece('a') });
        await beside.answers(3);
        beside.say({ state: FINISH });
        await beside.answers(4);
        expect(beside.said.slice(0, 4)).toEqual(['new', '0', '0', '0']);
        expect(push).toHaveBeenCalledTimes(1);
    });
});

describe('an answer', () => {
    it('to a piece comes when the piece is on the disk, not before', async () => {
        let written = (): void => {};
        writing((fd, data, at, length, position, done) => {
            written = () => fs.write(fd, data, at, length, position, done);
        });
        const upload = new Upload();
        upload.start();
        await upload.answers(2);
        const idle = written;
        upload.say({ state: APPEND, chunk: piece('a') });
        await until(() => expect(written).not.toBe(idle));
        await new Promise((done) => setImmediate(done));
        expect(upload.said).toEqual(['new', '0']);
        written();
        await upload.answers(3);
        expect(upload.said).toEqual(['new', '0', '0']);
        upload.channel.dispatchEvent(new Event('close'));
        await until(() => expect(temps()).toEqual([]));
    });
});

it('an upload whose browser goes just before the push is not pushed', async () => {
    let answer = (_: string): void => {};
    shell.mockImplementation(
        () =>
            new Promise<string>((resolve) => {
                answer = resolve;
            }),
    );
    const upload = new Upload();
    upload.start();
    await upload.answers(2);
    upload.say({ state: APPEND, chunk: piece('a') });
    await upload.answers(3);
    upload.say({ state: FINISH });
    await until(() => expect(shell).toHaveBeenCalled());
    upload.channel.dispatchEvent(new Event('close'));
    answer('');
    await until(() => expect(temps()).toEqual([]));
    await new Promise((done) => setImmediate(done));
    expect(push).not.toHaveBeenCalled();
});

describe('the temporary file of an upload whose browser goes during the push', () => {
    const refused =
        (code: string): (() => never) =>
        () => {
            throw Object.assign(new Error(`${code}: operation not permitted, unlink`), { code });
        };
    /** Up to the push, which goes on until `pushed` is called. */
    async function pushing(): Promise<{ upload: Upload; pushed: () => void }> {
        let pushed = (): void => {};
        push.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    pushed = resolve;
                }),
        );
        const upload = new Upload();
        upload.start();
        await upload.answers(2);
        upload.say({ state: APPEND, chunk: piece('a') });
        await upload.answers(3);
        upload.say({ state: FINISH });
        await until(() => expect(push).toHaveBeenCalled());
        return { upload, pushed: () => pushed() };
    }

    it('goes after the push when Windows does not let go of it before', async () => {
        const { upload, pushed } = await pushing();
        vi.mocked(unlinkSync).mockImplementationOnce(refused('EPERM'));
        upload.channel.dispatchEvent(new Event('close'));
        expect(temps()).toHaveLength(1);
        pushed();
        await until(() => expect(temps()).toEqual([]));
        expect(unlinkSync).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['has gone already', undefined],
        ['was not there any more', 'ENOENT'],
    ])('is not asked for twice when it %s', async (_how, code) => {
        const { upload, pushed } = await pushing();
        if (code) vi.mocked(unlinkSync).mockImplementationOnce(refused(code));
        upload.channel.dispatchEvent(new Event('close'));
        pushed();
        await new Promise((done) => setImmediate(done));
        expect(unlinkSync).toHaveBeenCalledTimes(1);
    });
});

it('the number of an upload starts again before it no longer fits the answer', async () => {
    FilePushReader['fileId'] = 32766;
    const ids: number[] = [];
    for (let i = 0; i < 2; i++) {
        const upload = new Upload();
        await upload.whole();
        ids.push(upload['id']);
    }
    expect(ids).toEqual([32767, 1]);
    expect(push).toHaveBeenCalledTimes(2);
});
