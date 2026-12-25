import Protocol from '../../../common/AdbProtocol';
import type { Multiplexer } from '../../../packages/multiplexer/Multiplexer';
import { BinaryReader } from '../../BinaryReader';
import { CommandControlMessage, FilePushState } from '../../controlMessage/CommandControlMessage';
import { join } from '../../pathUtils';
import FilePushHandler from './FilePushHandler';
import { FilePushResponseStatus } from './FilePushResponseStatus';
import { FilePushStream } from './FilePushStream';

/**
 * Minimal contract AdbkitFilePushStream needs from its host — just the remote
 * directory that files dropped now go to. ListFilesModal satisfies it
 * structurally, so it needs no `as any`. (#87)
 */
export interface FilePushTarget {
    getPath(): string;
}

export class AdbkitFilePushStream extends FilePushStream {
    private channels: Map<number, Multiplexer> = new Map();
    constructor(
        private readonly socket: Multiplexer,
        private readonly fileListingClient: FilePushTarget,
    ) {
        super();
    }
    public hasConnection(): boolean {
        return this.socket.readyState === this.socket.OPEN;
    }

    public isAllowedFile(): boolean {
        return true;
    }

    public getFolder(): string {
        return this.fileListingClient.getPath();
    }

    public getChannel(id: number): Multiplexer | undefined {
        const channel = this.channels.get(id);
        let code: FilePushResponseStatus = FilePushResponseStatus.NO_ERROR;
        if (!channel) {
            code = FilePushResponseStatus.ERROR_UNKNOWN_ID;
        }
        if (code) {
            this.emit('response', { id, code });
            return;
        }
        // Closed while the push was reading its file, with nothing waiting to be told.
        if (channel && channel.readyState !== channel.OPEN) throw new Error('connection closed');
        return channel;
    }

    public sendEventAppend({ id, chunk }: { id: number; chunk: Uint8Array }): void {
        const appendParams = { id, chunk, state: FilePushState.APPEND };
        const channel = this.getChannel(id);
        if (!channel) {
            return;
        }
        channel.send(CommandControlMessage.createPushFileCommand(appendParams).toUint8Array());
    }

    public sendEventFinish({ id }: { id: number }): void {
        const finishParams = { id, state: FilePushState.FINISH };
        const channel = this.getChannel(id);
        if (!channel) {
            return;
        }
        channel.send(CommandControlMessage.createPushFileCommand(finishParams).toUint8Array());
    }

    public sendEventNew({ id }: { id: number }): void {
        let pushId = id;
        const newParams = { id, state: FilePushState.NEW };
        const channel = this.socket.createChannel(new TextEncoder().encode(Protocol.SEND));
        const onMessage = (event: MessageEvent): void => {
            const reader = new BinaryReader(new Uint8Array(event.data as ArrayBuffer));
            // Distinct from the outer `id` param (the push-request id): this is the
            // device's response id. Renamed to avoid shadowing the parameter. (#84)
            const responseId = reader.readInt16BE();
            const code = reader.readInt8();
            if (code === FilePushResponseStatus.NEW_PUSH_ID) {
                this.channels.set(responseId, channel);
                pushId = responseId;
            }
            this.emit('response', { id: responseId, code });
        };
        const onClose = (event: CloseEvent): void => {
            // Also after a clean close: a push still waiting for an answer gets none
            // any more. After a push that is done, nothing waits and this is ignored.
            const { code, reason } = event;
            const message =
                code >= 4000
                    ? FilePushHandler.getErrorMessage(4000 - code, reason)
                    : reason || `connection closed (${code})`;
            this.emit('error', { id: pushId, error: new Error(message) });
            channel.removeEventListener('message', onMessage);
            channel.removeEventListener('close', onClose);
        };
        channel.addEventListener('message', onMessage);
        channel.addEventListener('close', onClose);
        channel.send(CommandControlMessage.createPushFileCommand(newParams).toUint8Array());
    }

    public sendEventStart(params: { id: number; folder: string; fileName: string; fileSize: number }): void {
        const { id, folder, fileName, fileSize } = params;
        const startParams = { id, fileName: join(folder, fileName), fileSize, state: FilePushState.START };
        const channel = this.getChannel(id);
        if (!channel) {
            return;
        }
        channel.send(CommandControlMessage.createPushFileCommand(startParams).toUint8Array());
    }

    public cancel({ id }: { id: number }): void {
        this.channels.get(id)?.close();
    }

    public release(): void {
        this.channels.forEach((channel) => {
            channel.close();
        });
    }
}
