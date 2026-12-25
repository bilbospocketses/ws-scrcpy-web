import type WS from 'ws';
import { ACTION } from '../../../common/Action';
import { ChannelCode } from '../../../common/ChannelCode';
import { ControlCenterCommand } from '../../../common/ControlCenterCommand';
import type { Multiplexer } from '../../../packages/multiplexer/Multiplexer';
import type { DeviceTrackerEvent } from '../../../types/DeviceTrackerEvent';
import type { DeviceTrackerEventList } from '../../../types/DeviceTrackerEventList';
import type GoogDeviceDescriptor from '../../../types/GoogDeviceDescriptor';
import { Logger } from '../../Logger';
import { Mw, type RequestParameters } from '../../mw/Mw';
import { describeError, messageBytes } from '../../services/connectionGuard';
import { ControlCenter } from '../services/ControlCenter';

export class DeviceTracker extends Mw {
    public static readonly TAG = 'DeviceTracker';
    private static readonly log = Logger.for('DeviceTracker');
    public static readonly type = 'android';
    private adt: ControlCenter = ControlCenter.getInstance();
    private readonly id: string;
    /** The connection can close before the center is ready. */
    private released = false;

    public static override processChannel(ws: Multiplexer, code: string): Mw | undefined {
        if (code !== ChannelCode.GTRC) {
            return;
        }
        return new DeviceTracker(ws);
    }

    public static override processRequest(ws: WS, params: RequestParameters): DeviceTracker | undefined {
        if (params.action !== ACTION.GOOG_DEVICE_LIST) {
            return;
        }
        return new DeviceTracker(ws);
    }

    constructor(ws: WS | Multiplexer) {
        super(ws);

        this.id = this.adt.getId();
        this.adt
            .init()
            .then(() => {
                if (this.released) {
                    return;
                }
                this.adt.on('device', this.sendDeviceMessage);
                this.buildAndSendMessage(this.adt.getDevices());
            })
            .catch((error: Error) => {
                DeviceTracker.log.error(error.message);
            });
    }

    private sendDeviceMessage = (device: GoogDeviceDescriptor): void => {
        const data: DeviceTrackerEvent<GoogDeviceDescriptor> = {
            device,
            id: this.id,
            name: this.adt.getName(),
        };
        this.sendMessage({
            id: -1,
            type: 'device',
            data,
        });
    };

    private buildAndSendMessage = (list: GoogDeviceDescriptor[]): void => {
        const data: DeviceTrackerEventList<GoogDeviceDescriptor> = {
            list,
            id: this.id,
            name: this.adt.getName(),
        };
        this.sendMessage({
            id: -1,
            type: 'devicelist',
            data,
        });
    };

    protected onSocketMessage(event: WS.MessageEvent): void {
        const command = ControlCenterCommand.fromJSON(event.data.toString());
        this.adt.runCommand(command).catch((error) => {
            // Neither the message nor the text of the error, which can quote it.
            DeviceTracker.log.error(`a command of ${messageBytes(event.data)} bytes failed (${describeError(error)})`);
        });
    }

    public override release(): void {
        this.released = true;
        super.release();
        this.adt.off('device', this.sendDeviceMessage);
    }
}
