import Size from '../Size';
import VideoSettings from '../VideoSettings';

/**
 * The video settings a device with nothing saved streams with
 * (`WebCodecsPlayer.preferredVideoSettings`). In a module of its own because
 * the config-stream dialog shows them without the player, which the home page
 * loads on demand.
 */
export const WEBCODECS_PREFERRED_SETTINGS: VideoSettings = new VideoSettings({
    lockedVideoOrientation: -1,
    bitrate: 8000000,
    maxFps: 15,
    iFrameInterval: 2,
    bounds: new Size(0, 0),
    sendFrameMeta: false,
});
