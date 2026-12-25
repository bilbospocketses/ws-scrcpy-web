import { TypedEmitter } from '../../../common/TypedEmitter';

export type PushResponse = { id: number; code: number };

interface FilePushStreamEvents {
    response: PushResponse;
    error: { id: number; error: Error };
}

export abstract class FilePushStream extends TypedEmitter<FilePushStreamEvents> {
    public abstract hasConnection(): boolean;
    public abstract isAllowedFile(file: File): boolean;
    /** The folder that files dropped now go to. */
    public abstract getFolder(): string;
    public abstract sendEventNew(params: { id: number }): void;
    public abstract sendEventStart(params: { id: number; folder: string; fileName: string; fileSize: number }): void;
    public abstract sendEventFinish(params: { id: number }): void;
    public abstract sendEventAppend(params: { id: number; chunk: Uint8Array }): void;
    /** Give up a push: the server drops what it has of the file. */
    public abstract cancel(params: { id: number }): void;
    public abstract release(): void;
}
