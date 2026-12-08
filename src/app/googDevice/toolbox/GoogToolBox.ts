import { CommandControlMessage } from '../../controlMessage/CommandControlMessage';
import { KeyCodeControlMessage } from '../../controlMessage/KeyCodeControlMessage';
import { TextControlMessage } from '../../controlMessage/TextControlMessage';
import type { BasePlayer } from '../../player/BasePlayer';
import { ToolBox, type ToolBoxGroup } from '../../toolbox/ToolBox';
import { ToolBoxButton } from '../../toolbox/ToolBoxButton';
import { ToolBoxCheckbox } from '../../toolbox/ToolBoxCheckbox';
import type { ToolBoxElement } from '../../toolbox/ToolBoxElement';
import SvgImage from '../../ui/SvgImage';
import KeyEvent from '../android/KeyEvent';
import { SendTextModal } from '../client/SendTextModal';
import type { StreamClientScrcpy } from '../client/StreamClientScrcpy';
import { captureFullResolutionScreenshot } from './fullResScreenshot';

const BUTTONS = [
    {
        title: 'Power',
        code: KeyEvent.KEYCODE_POWER,
        icon: SvgImage.Icon.POWER,
    },
    {
        title: 'Volume up',
        code: KeyEvent.KEYCODE_VOLUME_UP,
        icon: SvgImage.Icon.VOLUME_UP,
    },
    {
        title: 'Volume down',
        code: KeyEvent.KEYCODE_VOLUME_DOWN,
        icon: SvgImage.Icon.VOLUME_DOWN,
    },
    {
        title: 'Back',
        code: KeyEvent.KEYCODE_BACK,
        icon: SvgImage.Icon.BACK,
    },
    {
        title: 'Home',
        code: KeyEvent.KEYCODE_HOME,
        icon: SvgImage.Icon.HOME,
    },
    {
        title: 'Overview',
        code: KeyEvent.KEYCODE_APP_SWITCH,
        icon: SvgImage.Icon.OVERVIEW,
    },
];

export class GoogToolBox extends ToolBox {
    protected constructor(list: ToolBoxElement<any>[] | ToolBoxGroup[]) {
        super(list);
    }

    public static createToolBox(
        udid: string,
        player: BasePlayer,
        client: StreamClientScrcpy,
        deviceKind?: 'phone' | 'tablet' | 'tv',
        showDeviceTools = false,
    ): GoogToolBox {
        const playerName = player.getName();
        const handler = <K extends keyof HTMLElementEventMap, T extends HTMLElement>(
            type: K,
            element: ToolBoxElement<T>,
        ) => {
            if (!element.optional?.['code']) {
                return;
            }
            const { code } = element.optional;
            const action = type === 'mousedown' ? KeyEvent.ACTION_DOWN : KeyEvent.ACTION_UP;
            const event = new KeyCodeControlMessage(action, code, 0, 0);
            client.sendMessage(event);
        };

        const navigation: ToolBoxElement<any>[] = BUTTONS.map((item) => {
            const button = new ToolBoxButton(item.title, item.icon, {
                code: item.code,
            });
            button.addEventListener('mousedown', handler);
            button.addEventListener('mouseup', handler);
            return button;
        });
        const input: ToolBoxElement<any>[] = [];

        const keyboard = new ToolBoxCheckbox(
            'Capture keyboard',
            SvgImage.Icon.KEYBOARD,
            `capture_keyboard_${udid}_${playerName}`,
        );
        keyboard.getElement().checked = true;
        keyboard.addEventListener('click', (_, el) => {
            const element = el.getElement();
            client.setHandleKeyboardEvents(element.checked);
        });
        input.push(keyboard);

        const uhid = new ToolBoxCheckbox(
            'UHID Input (keyboard + mouse)',
            SvgImage.Icon.KEYBOARD,
            `uhid_input_${udid}_${playerName}`,
        );
        uhid.addEventListener('click', (_, el) => {
            const element = el.getElement();
            client.toggleUhid(element.checked);
        });
        input.push(uhid);

        // D-pad mode (default/unchecked) vs Touch mode (checked)
        const DPAD_TITLE = 'D-pad mode (click for Touch mode)';
        const TOUCH_TITLE = 'Touch mode (click for D-pad mode)';
        const inputMode = new ToolBoxCheckbox(
            DPAD_TITLE,
            { off: SvgImage.Icon.DPAD, on: SvgImage.Icon.TOUCH_HAND },
            `input_mode_${udid}_${playerName}`,
        );
        const inputModeLabel = inputMode.getAllElements()[1]!;

        // Seed default from deviceKind: phone/tablet → Touch; tv/undefined → D-pad.
        const startInTouch = deviceKind === 'phone' || deviceKind === 'tablet';
        if (startInTouch) {
            inputMode.getElement().checked = true;
            client.setDpadMode(false);
            inputModeLabel.title = TOUCH_TITLE;
        }

        inputMode.addEventListener('click', (_, el) => {
            const touchMode = el.getElement().checked;
            client.setDpadMode(!touchMode);
            inputModeLabel.title = touchMode ? TOUCH_TITLE : DPAD_TITLE;
        });
        input.push(inputMode);

        const capture: ToolBoxElement<any>[] = [];

        if (player.supportsScreenshot) {
            const screenshot = new ToolBoxButton(
                'Take screenshot (right-click: full resolution)',
                SvgImage.Icon.CAMERA,
            );
            screenshot.addEventListener('click', () => {
                player.createScreenshot(client.getDeviceName());
            });
            const button = screenshot.getElement();
            button.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                const originalTitle = button.title;
                button.disabled = true;
                button.title = 'Capturing full-resolution screenshot…';
                void captureFullResolutionScreenshot(
                    udid,
                    client.getDeviceName() || 'device',
                    player.getDisplayInfo()?.displayId,
                )
                    .catch((err: Error) => {
                        console.error('[GoogToolBox] full-resolution screenshot failed:', err);
                        button.title = `Full-resolution screenshot failed: ${err.message}`;
                        setTimeout(() => {
                            if (button.title.startsWith('Full-resolution screenshot failed')) {
                                button.title = originalTitle;
                            }
                        }, 5000);
                    })
                    .finally(() => {
                        button.disabled = false;
                        if (
                            button.title !== originalTitle &&
                            !button.title.startsWith('Full-resolution screenshot failed')
                        ) {
                            button.title = originalTitle;
                        }
                    });
            });
            capture.push(screenshot);
        }

        // GET: copy the device's selection to the host clipboard. This is what
        // upstream scrcpy sends for its MOD+c shortcut (input_manager.c,
        // SC_COPY_KEY_COPY; MOD is scrcpy's shortcut modifier, and a plain
        // Ctrl+C is forwarded to the device as keys): the device presses COPY
        // on its current selection, and the clipboard autosync we leave on
        // carries the new text back as a CLIPBOARD device message. With
        // copy_key NONE the device stays silent while autosync is on
        // (Controller.getClipboard only replies when it is off), so the button
        // did nothing at all.
        //
        // It still does nothing when there is no selection, and on Android 5
        // and 6: the server injects KEYCODE_COPY only from Android 7 (API 24),
        // and with autosync on it sends no reply of its own.
        const clipGet = new ToolBoxButton('copy device selection to host clipboard', SvgImage.Icon.CLIPBOARD_GET);
        clipGet.addEventListener('click', () => {
            client.sendMessage(CommandControlMessage.createGetClipboardCommand(CommandControlMessage.COPY_KEY_COPY));
        });
        capture.push(clipGet);

        // SET: push host clipboard to device
        const clipSet = new ToolBoxButton('push host clipboard to device', SvgImage.Icon.CLIPBOARD_SET);
        clipSet.addEventListener('click', async () => {
            if (!navigator.clipboard?.readText) {
                console.error('[GoogToolBox] navigator.clipboard.readText unavailable');
                return;
            }
            try {
                const text = await navigator.clipboard.readText();
                if (text) {
                    client.sendMessage(CommandControlMessage.createSetClipboardCommand(text));
                }
            } catch (err) {
                console.error('[GoogToolBox] clipboard read failed:', err);
            }
        });
        capture.push(clipSet);

        const sendText = new ToolBoxButton('Send text as key presses', SvgImage.Icon.SEND_TEXT);
        sendText.addEventListener('click', () => {
            new SendTextModal((text) => {
                client.sendMessage(new TextControlMessage(text));
            });
        });
        input.push(sendText);

        const view: ToolBoxElement<any>[] = [];

        const stats = new ToolBoxCheckbox(
            'Display quality stats',
            SvgImage.Icon.BAR_CHART,
            `quality_stats_${udid}_${playerName}`,
        );
        stats.addEventListener('click', (_, el) => {
            player.setShowQualityStats(el.getElement().checked);
        });
        view.push(stats);

        const mute = new ToolBoxCheckbox(
            'Mute audio',
            { off: SvgImage.Icon.VOLUME_UP, on: SvgImage.Icon.VOLUME_MUTE },
            `mute_audio_${udid}_${playerName}`,
        );
        mute.addEventListener('click', (_, el) => {
            client.setAudioVolume(el.getElement().checked ? 0 : 1);
        });
        view.push(mute);

        const refresh = new ToolBoxButton('Refresh stream', SvgImage.Icon.REFRESH);
        refresh.addEventListener('click', () => {
            client.refreshStream();
        });
        view.push(refresh);

        const fullscreen = new ToolBoxButton('Fullscreen', SvgImage.Icon.FULLSCREEN);
        fullscreen.addEventListener('click', () => {
            client.toggleFullscreen();
        });
        view.push(fullscreen);

        if (showDeviceTools) {
            const shell = new ToolBoxButton('Open shell', SvgImage.Icon.TERMINAL);
            shell.addEventListener('click', () => void client.openShell());
            view.push(shell);

            const files = new ToolBoxButton('Show device files', SvgImage.Icon.FOLDER);
            files.addEventListener('click', () => void client.openFiles());
            view.push(files);
        }

        const groups: ToolBoxGroup[] = [
            { label: 'Navigation', items: navigation },
            { label: 'Input', items: input },
            { label: 'Capture', items: capture },
            { label: 'View', items: view },
        ];
        return new GoogToolBox(groups);
    }
}
