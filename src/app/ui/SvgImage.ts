import ArrowBackSVG from '../../public/images/buttons/arrow_back.svg';
import BarChartSVG from '../../public/images/buttons/bar_chart.svg';
import CancelSVG from '../../public/images/buttons/cancel.svg';
import ClipboardGetSVG from '../../public/images/buttons/clipboard_get.svg';
import ClipboardSetSVG from '../../public/images/buttons/clipboard_set.svg';
import DevicePhoneSVG from '../../public/images/buttons/device_phone.svg';
import DeviceTabletSVG from '../../public/images/buttons/device_tablet.svg';
import DeviceTvSVG from '../../public/images/buttons/device_tv.svg';
import DpadSVG from '../../public/images/buttons/dpad.svg';
import MenuSVG from '../../public/images/buttons/menu.svg';
import OfflineSVG from '../../public/images/buttons/offline.svg';
import RefreshSVG from '../../public/images/buttons/refresh.svg';
import SendTextSVG from '../../public/images/buttons/send_text.svg';
import SettingsSVG from '../../public/images/buttons/settings.svg';
import ToggleOffSVG from '../../public/images/buttons/toggle_off.svg';
import ToggleOnSVG from '../../public/images/buttons/toggle_on.svg';
import TouchSVG from '../../public/images/buttons/touch.svg';
import KeyboardSVG from '../../public/images/skin-light/ic_keyboard_678_48dp.svg';
import MoreSVG from '../../public/images/skin-light/ic_more_horiz_678_48dp.svg';
import CameraSVG from '../../public/images/skin-light/ic_photo_camera_678_48dp.svg';
import PowerSVG from '../../public/images/skin-light/ic_power_settings_new_678_48px.svg';
import VolumeDownSVG from '../../public/images/skin-light/ic_volume_down_678_48px.svg';
import VolumeUpSVG from '../../public/images/skin-light/ic_volume_up_678_48px.svg';
import BackSVG from '../../public/images/skin-light/System_Back_678.svg';
import HomeSVG from '../../public/images/skin-light/System_Home_678.svg';
import OverviewSVG from '../../public/images/skin-light/System_Overview_678.svg';
import { removeSvgTitles } from './svgTitles';

/* Dock-only glyphs. They are inline strings rather than new asset files because
 * they are tiny, need no per-theme variants, and inherit currentColor. */
const VolumeMuteSVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3 2.5 2.5-1.5 1.5L15 13.5 12.5 16 11 14.5 13.5 12 11 9.5 12.5 8 15 10.5 17.5 8 19 9.5 16.5 12z"/></svg>';
const FullscreenSVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M5 5h5v2H7v3H5V5zm9 0h5v5h-2V7h-3V5zM5 14h2v3h3v2H5v-5zm12 3v-3h2v5h-5v-2h3z"/></svg>';
const TerminalSVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M3 5h18v14H3V5zm2 2v10h14V7H5zm2 1.5 3 2.5-3 2.5V8.5zm5 4h4v1.5h-4V12.5z"/></svg>';
const FolderSVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H3v16h18V8h-9l-2-4z"/></svg>';

export enum Icon {
    BACK = 0,
    HOME = 1,
    OVERVIEW = 2,
    POWER = 3,
    VOLUME_UP = 4,
    VOLUME_DOWN = 5,
    MORE = 6,
    CAMERA = 7,
    KEYBOARD = 8,
    CANCEL = 9,
    OFFLINE = 10,
    REFRESH = 11,
    SETTINGS = 12,
    MENU = 13,
    ARROW_BACK = 14,
    TOGGLE_ON = 15,
    TOGGLE_OFF = 16,
    BAR_CHART = 17,
    DPAD = 18,
    TOUCH_HAND = 19,
    CLIPBOARD_GET = 20,
    CLIPBOARD_SET = 21,
    DEVICE_TV = 22,
    DEVICE_TABLET = 23,
    DEVICE_PHONE = 24,
    VOLUME_MUTE = 25,
    FULLSCREEN = 26,
    TERMINAL = 27,
    FOLDER = 28,
    SEND_TEXT = 29,
}

export default class SvgImage {
    static Icon = Icon;
    private static getSvgString(type: Icon): string {
        switch (type) {
            case Icon.KEYBOARD:
                return KeyboardSVG;
            case Icon.MORE:
                return MoreSVG;
            case Icon.CAMERA:
                return CameraSVG;
            case Icon.POWER:
                return PowerSVG;
            case Icon.VOLUME_DOWN:
                return VolumeDownSVG;
            case Icon.VOLUME_UP:
                return VolumeUpSVG;
            case Icon.VOLUME_MUTE:
                return VolumeMuteSVG;
            case Icon.FULLSCREEN:
                return FullscreenSVG;
            case Icon.TERMINAL:
                return TerminalSVG;
            case Icon.FOLDER:
                return FolderSVG;
            case Icon.BACK:
                return BackSVG;
            case Icon.HOME:
                return HomeSVG;
            case Icon.OVERVIEW:
                return OverviewSVG;
            case Icon.CANCEL:
                return CancelSVG;
            case Icon.OFFLINE:
                return OfflineSVG;
            case Icon.REFRESH:
                return RefreshSVG;
            case Icon.SETTINGS:
                return SettingsSVG;
            case Icon.MENU:
                return MenuSVG;
            case Icon.ARROW_BACK:
                return ArrowBackSVG;
            case Icon.TOGGLE_ON:
                return ToggleOnSVG;
            case Icon.TOGGLE_OFF:
                return ToggleOffSVG;
            case Icon.BAR_CHART:
                return BarChartSVG;
            case Icon.DPAD:
                return DpadSVG;
            case Icon.TOUCH_HAND:
                return TouchSVG;
            case Icon.CLIPBOARD_GET:
                return ClipboardGetSVG;
            case Icon.CLIPBOARD_SET:
                return ClipboardSetSVG;
            case Icon.DEVICE_TV:
                return DeviceTvSVG;
            case Icon.DEVICE_TABLET:
                return DeviceTabletSVG;
            case Icon.DEVICE_PHONE:
                return DevicePhoneSVG;
            case Icon.SEND_TEXT:
                return SendTextSVG;
            default:
                return '';
        }
    }
    public static create(type: Icon): Element {
        const dummy = document.createElement('div');
        dummy.innerHTML = this.getSvgString(type);
        const svg = dummy.children[0]!;
        removeSvgTitles(svg);
        return svg;
    }
}
