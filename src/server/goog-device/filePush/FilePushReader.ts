import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CommandControlMessage, FilePushState } from '../../../app/controlMessage/CommandControlMessage';
import { FilePushResponseStatus } from '../../../app/googDevice/filePush/FilePushResponseStatus';
import { AdbClient } from '../../AdbClient';
import { adbFailureReason } from '../../adbFailure';
import { Config } from '../../Config';
import { Logger } from '../../Logger';
import { assertSafeRemotePath, serialInLog, shArg } from '../../security/deviceInput';
import { describeError, giveUpConnection, messageBytes } from '../../services/connectionGuard';
import { closeReason } from '../../util/closeReason';

enum State {
    INITIAL = 0,
    NEW = 1,
    START = 2,
    APPEND = 3,
    FINISH = 4,
    CANCEL = 5,
}

export class FilePushReader {
    private static fileId = 1;
    /** The answers carry the id as a signed 16-bit number, and so do the browser's. */
    private static maxId = 32767;

    public static handle(serial: string, channel: WebSocket): FilePushReader {
        return new FilePushReader(serial, channel);
    }

    public static getNextId(): number {
        this.fileId++;
        if (this.fileId > this.maxId) {
            this.fileId = 1;
        }
        return this.fileId;
    }

    private static createResponse(id: number, code: number): Buffer {
        const buffer = Buffer.alloc(3);
        let offset = 0;
        offset = buffer.writeInt16BE(id, offset);
        buffer.writeInt8(code, offset);
        return buffer;
    }

    private adbClient = new AdbClient(Config.getInstance().adbPath);
    private fileName = '';
    private pushId = -1;
    private state: State = State.INITIAL;
    private tempFilePath = '';
    private writeStream?: fs.WriteStream | undefined;
    private disposed = false;

    constructor(
        private readonly serial: string,
        private readonly channel: WebSocket,
    ) {
        channel.addEventListener('message', this.onMessage);
        channel.addEventListener('close', this.onClose);
    }

    private verifyId(id: number): boolean {
        if (id !== this.pushId) {
            this.closeWithError(FilePushResponseStatus.ERROR_UNKNOWN_ID);
            return false;
        }
        return true;
    }

    private sendResponse(status: FilePushResponseStatus): void {
        if (this.channel.readyState === this.channel.CLOSING || this.channel.readyState === this.channel.CLOSED) {
            return;
        }
        this.channel.send(FilePushReader.createResponse(this.pushId, status) as unknown as BufferSource);
    }

    private closeWithError(code: number, message?: string): void {
        this.channel.removeEventListener('message', this.onMessage);
        this.channel.removeEventListener('close', this.onClose);
        this.channel.close(4000 - code, message === undefined ? undefined : closeReason(message));
        this.release();
    }

    private onMessage = (event: MessageEvent): void => {
        this.handleMessage(event).catch((error) => giveUpConnection(this.channel, error, messageBytes(event.data)));
    };

    private handleMessage = async (event: MessageEvent): Promise<void> => {
        const command = CommandControlMessage.pushFileCommandFromData(new Uint8Array(event.data as ArrayBuffer));

        const { id, state } = command;
        switch (state) {
            case FilePushState.NEW:
                if (this.state !== State.INITIAL) {
                    this.closeWithError(FilePushResponseStatus.ERROR_INVALID_STATE);
                    return;
                }
                this.state = State.NEW;
                this.pushId = FilePushReader.getNextId();
                this.sendResponse(FilePushResponseStatus.NEW_PUSH_ID);
                break;
            case FilePushState.START: {
                if (!this.verifyId(id)) {
                    return;
                }
                if (this.state !== State.NEW) {
                    this.closeWithError(FilePushResponseStatus.ERROR_INVALID_STATE);
                    return;
                }
                const { fileName, fileSize } = command;
                // The destination is passed to `adb push` as an argv element, so
                // reject an empty/NUL value or a leading "-" (adb option injection)
                // before using it.
                let safeFileName: string;
                try {
                    safeFileName = assertSafeRemotePath(fileName);
                } catch {
                    this.closeWithError(FilePushResponseStatus.ERROR_INVALID_NAME);
                    return;
                }
                if (!fileSize) {
                    this.closeWithError(FilePushResponseStatus.ERROR_INCORRECT_SIZE);
                    return;
                }
                this.fileName = safeFileName;
                this.state = State.START;
                // Create a temp file to accumulate chunks
                this.tempFilePath = path.join(os.tmpdir(), `adb_push_${this.pushId}_${Date.now()}`);
                this.writeStream = fs.createWriteStream(this.tempFilePath);
                // Without a listener its error would end the server. It stays on, also
                // after a release, for one that comes while the stream is being closed.
                this.writeStream.on('error', this.onTempError);
                this.writeStream.once('open', () => this.confirm());
                break;
            }
            case FilePushState.APPEND: {
                if (!this.verifyId(id)) {
                    return;
                }
                const { chunk } = command;
                if (!chunk?.length) {
                    this.closeWithError(FilePushResponseStatus.ERROR_INCORRECT_SIZE);
                    return;
                }
                if (this.state === State.START) {
                    this.state = State.APPEND;
                } else if (this.state !== State.APPEND) {
                    this.closeWithError(FilePushResponseStatus.ERROR_INVALID_STATE);
                    return;
                }
                // Not before it is written: the browser would take a piece for stored
                // that is not, and be sending the next one when it hears of it. If it
                // fails, `onTempError` answers.
                this.writeStream?.write(chunk, (error) => {
                    if (!error) this.confirm();
                });
                break;
            }
            case FilePushState.FINISH: {
                if (!this.verifyId(id)) {
                    return;
                }
                if (this.state !== State.APPEND) {
                    this.closeWithError(FilePushResponseStatus.ERROR_INVALID_STATE);
                    return;
                }
                this.state = State.FINISH;
                const stream = this.writeStream;
                // Told here first, before the stream's `error`: a file that is cut short
                // must not be pushed as the whole one.
                const failed = await new Promise<Error | null | undefined>((resolve) => stream?.end(resolve));
                if (failed) this.onTempError(failed);
                if (this.disposed) return;
                this.writeStream = undefined;
                // Push temp file to device. §25 — using-declaration replaces
                // the prior try/finally cleanupTempFile. Inline because
                // cleanupTempFile is an existing instance method we don't
                // want to surface as a public Disposable on the reader; the
                // dispose fires on every exit path including the early
                // `return` inside the catch.
                {
                    using _tempFileCleanup = {
                        [Symbol.dispose]: (): void => {
                            this.cleanupTempFile();
                        },
                    };
                    try {
                        // Into a folder, or a link to one, adb would push the file
                        // under the name of the temp file.
                        const isFolder = `[ -d ${shArg(this.fileName)} ] && echo folder || true`;
                        const answer = await this.adbClient.shell(this.serial, isFolder);
                        // The browser has gone meanwhile, and the temp file with it.
                        if (this.disposed) return;
                        if (answer === 'folder') {
                            this.closeWithError(
                                FilePushResponseStatus.ERROR_FAILED_TO_CREATE,
                                'a folder has this name',
                            );
                            return;
                        }
                        await this.adbClient.push(this.serial, this.tempFilePath, this.fileName);
                        this.sendResponse(FilePushResponseStatus.NO_ERROR);
                    } catch (error: any) {
                        // Not the file's name, nor the text of the error, which quotes it.
                        Logger.for('FilePushReader').error(
                            `Push error (${serialInLog(this.serial)}):`,
                            describeError(error),
                        );
                        this.closeWithError(FilePushResponseStatus.ERROR_OTHER, adbFailureReason(error));
                        return;
                    }
                }
                this.release();
                break;
            }
            case FilePushState.CANCEL:
                if (!this.verifyId(id)) {
                    return;
                }
                this.state = State.CANCEL;
                this.sendResponse(FilePushResponseStatus.NO_ERROR);
                this.release();
                break;
            default:
                if (!this.verifyId(id)) {
                    return;
                }
                this.closeWithError(FilePushResponseStatus.ERROR_INVALID_STATE);
        }
    };

    /** The step is done; the browser sends the next one. Not once the upload has ended. */
    private confirm(): void {
        if (!this.disposed) this.sendResponse(FilePushResponseStatus.NO_ERROR);
    }

    /** The temp folder is full, not writable, or gone: this upload fails, once, and nothing else does. */
    private onTempError = (error: NodeJS.ErrnoException): void => {
        if (this.disposed) return;
        Logger.for('FilePushReader').error(`Temp file error (${serialInLog(this.serial)}):`, describeError(error));
        // `ENOSPC: no space left on device, write`, or with the server's own path at the end.
        const [, reason = 'it could not be written'] = /^E[A-Z0-9]+: ([^,]+)/.exec(error.message) ?? [];
        this.closeWithError(
            error.code === 'ENOSPC'
                ? FilePushResponseStatus.ERROR_NO_SPACE
                : FilePushResponseStatus.ERROR_FAILED_TO_WRITE,
            `the server could not store the file: ${reason}`,
        );
    };

    /**
     * Remove the temp file. When the browser goes while adb still pushes it, Windows
     * refuses that; its path is kept then, and the cleanup after the push tries again.
     */
    private cleanupTempFile(): void {
        const { tempFilePath, writeStream } = this;
        this.writeStream = undefined;
        if (!tempFilePath) return;
        const unlink = (): void => {
            try {
                fs.unlinkSync(tempFilePath);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
            }
            this.tempFilePath = '';
        };
        // A stream just made has not made its file yet: removed before the stream
        // is closed, the file would come after that, and stay.
        if (writeStream && !writeStream.closed) {
            writeStream.once('close', unlink);
            writeStream.destroy();
        } else {
            unlink();
        }
    }

    private onClose = (): void => {
        this.release();
    };

    public release(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.cleanupTempFile();
        this.channel.removeEventListener('message', this.onMessage);
        this.channel.removeEventListener('close', this.onClose);
        const { readyState, CLOSED, CLOSING } = this.channel;
        if (readyState !== CLOSED && readyState !== CLOSING) {
            this.channel.close();
        }
    }
}
