import type { SavedVideo } from '../app/googDevice/client/codecSelection';
import type VideoSettings from '../app/VideoSettings';
import type { ACTION } from '../common/Action';
import type { ParamsStream } from './ParamsStream';

export interface ParamsStreamScrcpy extends ParamsStream {
    action: ACTION.STREAM_SCRCPY;
    fitToScreen?: boolean | undefined;
    videoSettings?: VideoSettings | undefined;
    videoCodec?: string | undefined;
    audioCodec?: string | undefined;
    audioEnabled?: boolean | undefined;
    audioSource?: 'playback' | 'output' | 'mic' | undefined;
    encoderName?: string | undefined;
    /**
     * What is saved for the device, for a stream that names no `videoCodec`:
     * its codec and encoder are used as far as the device still has them.
     */
    savedVideo?: SavedVideo | undefined;
}
