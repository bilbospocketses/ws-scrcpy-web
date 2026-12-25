import { DragAndDropHandler, type DragEventListener } from '../DragAndDropHandler';
import { FilePushResponseStatus } from './FilePushResponseStatus';
import type { FilePushStream, PushResponse } from './FilePushStream';

type Waiter = {
    resolve: (response: PushResponse) => void;
    reject: (error: Error) => void;
};

export type PushUpdateParams = {
    /** Which upload this is about. Two at once can have one name, and `pushId` is there only once the server gave it. */
    upload: number;
    pushId: number;
    /** Where it goes: the folder at the time of the drop, whichever is open by now. */
    folder: string;
    fileName: string;
    message: string;
    progress: number;
    error: boolean;
    finished: boolean;
};

export interface DragAndPushListener {
    onDragEnter: () => boolean;
    onDragLeave: () => boolean;
    onDrop: () => boolean;
    onFilePushUpdate: (data: PushUpdateParams) => void;
    /** A file that no upload could be begun for. */
    onError: (error: Error | string, fileName: string) => void;
}

const TAG = '[FilePushHandler]';

export default class FilePushHandler implements DragEventListener {
    public static readonly REQUEST_NEW_PUSH_ID = 0; // ignored on server, when state is `NEW_PUSH_ID`

    /** Of the page, not of a handler: the dialog gets a new one with each connection. */
    private static lastUpload = 0;

    /** By push id, oldest first: the pushes that have no id yet all wait under REQUEST_NEW_PUSH_ID. */
    private responseWaiter: Map<number, Waiter[]> = new Map();
    private listeners: Set<DragAndPushListener> = new Set();

    constructor(
        private readonly element: HTMLElement,
        private readonly filePushStream: FilePushStream,
    ) {
        DragAndDropHandler.addEventListener(this);
        filePushStream.on('response', this.onStreamResponse);
        filePushStream.on('error', this.onStreamError);
    }

    private sendUpdate(params: PushUpdateParams): void {
        this.listeners.forEach((listener) => {
            listener.onFilePushUpdate(params);
        });
    }

    private static refusal(code: number): Error {
        return new Error(RESPONSE_CODES.get(code) || `unknown error (${code})`);
    }

    private static async getStreamReader(file: File): Promise<{
        reader: ReadableStreamDefaultReader<Uint8Array>;
        result: ReadableStreamReadResult<Uint8Array>;
    }> {
        const blob = await new Response(file).blob();
        const reader = blob.stream().getReader() as ReadableStreamDefaultReader<Uint8Array>;
        const result = await reader.read();
        return { reader, result };
    }

    /** Push a file. However it fails, the listeners hear of it, so that none counts it as running for ever. */
    private async pushFile(file: File): Promise<void> {
        if (!this.filePushStream.hasConnection()) {
            this.listeners.forEach((listener) => {
                listener.onError('not connected to the device', file.name);
            });
            return;
        }
        const upload = ++FilePushHandler.lastUpload;
        // Now, not when the server is ready for the file: another folder may be open by then.
        const folder = this.filePushStream.getFolder();
        try {
            await this.sendFile(file, upload, folder);
        } catch (error) {
            this.sendUpdate({
                upload,
                folder,
                pushId: FilePushHandler.REQUEST_NEW_PUSH_ID,
                fileName: file.name,
                message: error instanceof Error ? error.message : String(error),
                progress: -1,
                error: true,
                finished: true,
            });
        }
    }

    private async sendFile(file: File, upload: number, folder: string): Promise<void> {
        const id = FilePushHandler.REQUEST_NEW_PUSH_ID;
        this.sendUpdate({
            upload,
            pushId: id,
            folder,
            fileName: file.name,
            message: 'begins...',
            progress: 0,
            error: false,
            finished: false,
        });
        this.filePushStream.sendEventNew({ id });
        const { code: pushId } = await this.waitForResponse(id);
        if (pushId <= 0) throw FilePushHandler.refusal(pushId);
        try {
            await this.sendContent(file, upload, pushId, folder);
        } catch (error) {
            // The server waits for the rest, with what it has in a temporary file, until its channel closes.
            this.filePushStream.cancel({ id: pushId });
            throw error;
        }
    }

    private async sendContent(file: File, upload: number, pushId: number, folder: string): Promise<void> {
        const start = Date.now();
        const { name: fileName, size: fileSize } = file;
        const waitPromise = this.waitForResponse(pushId);
        this.filePushStream.sendEventStart({ id: pushId, folder, fileName, fileSize });
        const [{ code: startResponseCode }, { reader, result }] = await Promise.all([
            waitPromise,
            FilePushHandler.getStreamReader(file),
        ]);
        if (startResponseCode !== FilePushResponseStatus.NO_ERROR) throw FilePushHandler.refusal(startResponseCode);
        let receivedBytes = 0;

        const processData = async ({
            done,
            value,
        }: {
            done: boolean;
            value?: Uint8Array | undefined;
        }): Promise<void> => {
            if (done || !value) {
                this.filePushStream.sendEventFinish({ id: pushId });
                const { code: finishResponseCode } = await this.waitForResponse(pushId);
                if (finishResponseCode !== 0) throw FilePushHandler.refusal(finishResponseCode);
                this.sendUpdate({
                    upload,
                    pushId,
                    folder,
                    fileName,
                    message: 'success!',
                    progress: 100,
                    error: false,
                    finished: true,
                });
                console.log(TAG, `File "${fileName}" uploaded in ${Date.now() - start}ms`);
                return;
            }

            receivedBytes += value.length;
            this.filePushStream.sendEventAppend({ id: pushId, chunk: value });

            const [{ code: appendResponseCode }, result] = await Promise.all([
                this.waitForResponse(pushId),
                reader.read(),
            ]);
            if (appendResponseCode !== 0) throw FilePushHandler.refusal(appendResponseCode);
            const progress = (receivedBytes * 100) / fileSize;
            const message = `${progress.toFixed(2)}%`;
            this.sendUpdate({ upload, pushId, folder, fileName, message, progress, error: false, finished: false });
            return processData(result);
        };
        return processData(result);
    }

    private waitForResponse(pushId: number): Promise<PushResponse> {
        return new Promise((resolve, reject) => {
            const waiting = this.responseWaiter.get(pushId) ?? [];
            waiting.push({ resolve, reject });
            this.responseWaiter.set(pushId, waiting);
        });
    }

    /** The oldest push waiting for this id, which waits no longer. */
    private takeWaiter(id: number): Waiter | undefined {
        const waiting = this.responseWaiter.get(id);
        const waiter = waiting?.shift();
        if (waiting?.length === 0) this.responseWaiter.delete(id);
        return waiter;
    }

    /**
     * A push's channel has closed. One that waits for an answer fails; one that is
     * done waits for nothing; one that is reading its file fails on its next send.
     */
    onStreamError = ({ id, error }: { id: number; error: Error }): void => {
        this.takeWaiter(id)?.reject(error);
    };

    onStreamResponse = (response: PushResponse): void => {
        let value: PushResponse;
        const { code, id: idInResponse } = response;
        const id = code === FilePushResponseStatus.NEW_PUSH_ID ? FilePushHandler.REQUEST_NEW_PUSH_ID : response.id;
        const waiter = this.takeWaiter(id);
        if (!waiter) {
            console.warn(TAG, `Unexpected push id: "${id}", ${JSON.stringify(response)}`);
            return;
        }
        if (code === FilePushResponseStatus.NEW_PUSH_ID) {
            value = { id, code: idInResponse };
        } else {
            value = { id, code: code };
        }
        waiter.resolve(value);
    };
    public onFilesDrop(files: File[]): boolean {
        this.listeners.forEach((listener) => {
            listener.onDrop();
        });
        files.forEach((file: File) => {
            const { type, name } = file;
            if (this.filePushStream.isAllowedFile(file)) {
                this.pushFile(file);
            } else {
                const errorParams: PushUpdateParams = {
                    upload: ++FilePushHandler.lastUpload,
                    folder: this.filePushStream.getFolder(),
                    pushId: FilePushHandler.REQUEST_NEW_PUSH_ID,
                    fileName: name,
                    message: `unsupported type "${type}"`,
                    progress: -1,
                    error: true,
                    finished: true,
                };
                this.sendUpdate(errorParams);
            }
        });
        return true;
    }

    public static getErrorMessage(code: number, message?: string): string {
        return message || RESPONSE_CODES.get(code) || 'unknown error';
    }

    public onDragEnter(): boolean {
        let handled = false;
        this.listeners.forEach((listener) => {
            handled = handled || listener.onDragEnter();
        });
        return handled;
    }

    public onDragLeave(): boolean {
        let handled = false;
        this.listeners.forEach((listener) => {
            handled = handled || listener.onDragLeave();
        });
        return handled;
    }

    public getElement(): HTMLElement {
        return this.element;
    }

    public release(): void {
        this.filePushStream.off('response', this.onStreamResponse);
        this.filePushStream.off('error', this.onStreamError);
        this.filePushStream.release();
        DragAndDropHandler.removeEventListener(this);
        this.listeners.clear();
    }

    public addEventListener(listener: DragAndPushListener): void {
        this.listeners.add(listener);
    }
    public removeEventListener(listener: DragAndPushListener): void {
        this.listeners.delete(listener);
    }
}

const RESPONSE_CODES = new Map([
    [FilePushResponseStatus.NEW_PUSH_ID, 'new push id'],
    [FilePushResponseStatus.NO_ERROR, 'no error'],

    [FilePushResponseStatus.ERROR_INVALID_NAME, 'invalid name'],
    [FilePushResponseStatus.ERROR_NO_SPACE, 'no space'],
    [FilePushResponseStatus.ERROR_FAILED_TO_DELETE, 'failed to delete existing'],
    [FilePushResponseStatus.ERROR_FAILED_TO_CREATE, 'failed to create new file'],
    [FilePushResponseStatus.ERROR_FILE_NOT_FOUND, 'file not found'],
    [FilePushResponseStatus.ERROR_FAILED_TO_WRITE, 'failed to write to file'],
    [FilePushResponseStatus.ERROR_FILE_IS_BUSY, 'file is busy'],
    [FilePushResponseStatus.ERROR_INVALID_STATE, 'invalid state'],
    [FilePushResponseStatus.ERROR_UNKNOWN_ID, 'unknown id'],
    [FilePushResponseStatus.ERROR_NO_FREE_ID, 'no free id'],
    [FilePushResponseStatus.ERROR_INCORRECT_SIZE, 'incorrect size'],
]);
