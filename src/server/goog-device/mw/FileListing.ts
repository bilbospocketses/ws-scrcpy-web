import Protocol from '../../../common/AdbProtocol';
import { ChannelCode } from '../../../common/ChannelCode';
import type { Multiplexer } from '../../../packages/multiplexer/Multiplexer';
import { Logger } from '../../Logger';
import { Mw } from '../../mw/Mw';
import { serialInLog } from '../../security/deviceInput';
import { describeError } from '../../services/connectionGuard';
import { closeReason } from '../../util/closeReason';
import { AdbUtils } from '../AdbUtils';
import { FilePushReader } from '../filePush/FilePushReader';

export class FileListing extends Mw {
    public static readonly TAG = 'FileListing';
    private static readonly log = Logger.for('FileListing');
    protected override name = 'FileListing';

    public static override processChannel(ws: Multiplexer, code: string, data: ArrayBuffer): Mw | undefined {
        // Only log channels WE handle (FSLS). The Mw framework calls every registered
        // processChannel with every code, so logging before this guard spammed the log
        // with other middlewares' codes (HSTS/GTRC) on every page load — even with no
        // device connected.
        if (code !== ChannelCode.FSLS) {
            return;
        }
        FileListing.log.info(`processChannel: code="${code}", dataLen=${data?.byteLength ?? 0}`);
        if (!data || data.byteLength < 4) {
            FileListing.log.error('processChannel: data too short');
            return;
        }
        const buffer = Buffer.from(data);
        const length = buffer.readInt32LE(0);
        const serial = new TextDecoder().decode(buffer.slice(4, 4 + length));
        FileListing.log.info(`processChannel: accepted for serial="${serialInLog(serial)}"`);
        return new FileListing(ws, serial);
    }

    constructor(
        ws: Multiplexer,
        private readonly serial: string,
    ) {
        super(ws);
        ws.on('channel', (params) => {
            FileListing.handleNewChannel(this.serial, params.channel, params.data);
        });
    }

    protected override sendMessage = (): void => {
        throw Error('Do not use this method. You must send data over channels');
    };

    protected onSocketMessage(): void {
        // Nothing here. All communication are performed over the channels. See `handleNewChannel` below.
    }

    private static handleNewChannel(serial: string, channel: Multiplexer, arrayBuffer: ArrayBuffer): void {
        const data = Buffer.from(arrayBuffer);
        if (data.length < 4) {
            FileListing.log.error(`Invalid message. Too short (${data.length})`);
            return;
        }
        let offset = 0;
        const cmd = new TextDecoder().decode(data.slice(offset, 4));
        offset += 4;
        switch (cmd) {
            case Protocol.LIST:
            case Protocol.STAT:
            case Protocol.RECV: {
                const length = data.readUInt32LE(offset);
                offset += 4;
                const pathBuffer = data.slice(offset, offset + length);
                const pathString = new TextDecoder().decode(pathBuffer);
                FileListing.handle(cmd, serial, pathString, channel).catch((error) => {
                    // Not the text of the error: it quotes the path.
                    FileListing.log.error(`${cmd} on ${serialInLog(serial)} failed (${describeError(error)})`);
                });
                break;
            }
            case Protocol.SEND:
                FilePushReader.handle(serial, channel);
                break;
            default:
                FileListing.log.error(`Invalid message. Wrong command (${data.length} bytes)`);
                channel.close(4001, closeReason(`Invalid message. Wrong command (${cmd})`));
                break;
        }
    }

    private static async handle(cmd: string, serial: string, pathString: string, channel: Multiplexer): Promise<void> {
        try {
            if (cmd === Protocol.STAT) {
                return AdbUtils.pipeStatToStream(serial, pathString, channel);
            }
            if (cmd === Protocol.LIST) {
                return AdbUtils.pipeReadDirToStream(serial, pathString, channel);
            }
            if (cmd === Protocol.RECV) {
                return AdbUtils.pipePullFileToStream(serial, pathString, channel);
            }
        } catch (error: any) {
            FileListing.sendError(error?.message, channel);
        }
    }

    private static sendError(message: string, channel: Multiplexer): void {
        if (channel.readyState === channel.OPEN) {
            const length = Buffer.byteLength(message, 'utf-8');
            const buf = Buffer.alloc(4 + 4 + length);
            let offset = buf.write(Protocol.FAIL, 'ascii');
            offset = buf.writeUInt32LE(length, offset);
            buf.write(message, offset, 'utf-8');
            channel.send(buf);
            channel.close();
        }
    }
}
