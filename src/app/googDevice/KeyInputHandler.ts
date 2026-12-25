import { KeyCodeControlMessage } from '../controlMessage/KeyCodeControlMessage';
import KeyEvent from './android/KeyEvent';
import { KeyToCodeMap } from './KeyToCodeMap';

export interface KeyEventListener {
    onKeyEvent: (event: KeyCodeControlMessage) => void;
}

export class KeyInputHandler {
    private static readonly repeatCounter: Map<number, number> = new Map();
    /**
     * Each listener with the keys it was told are down and not yet up:
     * `KeyboardEvent.code` to Android key code. Kept apart, because a stream can
     * start or stop listening while a key is held for another one.
     */
    private static readonly listeners: Map<KeyEventListener, Map<string, number>> = new Map();
    private static handler = (event: Event): void => {
        const keyboardEvent = event as KeyboardEvent;
        const keyCode = KeyToCodeMap.get(keyboardEvent.code);
        if (!keyCode) {
            return;
        }
        // A new press is for every listener. A repeat or a release is only for
        // those that have the key down: for the others it belongs to a press
        // made before they listened, or one they were already told is over.
        const { code } = keyboardEvent;
        const isNewPress = keyboardEvent.type === 'keydown' && !keyboardEvent.repeat;
        const receivers = [...KeyInputHandler.listeners].filter(([, held]) => isNewPress || held.has(code));
        if (receivers.length === 0) {
            event.preventDefault();
            return;
        }
        let action: typeof KeyEvent.ACTION_DOWN | typeof KeyEvent.ACTION_UP;
        let repeatCount = 0;
        if (keyboardEvent.type === 'keydown') {
            action = KeyEvent.ACTION_DOWN;
            for (const [, held] of receivers) held.set(code, keyCode);
            if (keyboardEvent.repeat) {
                let count = KeyInputHandler.repeatCounter.get(keyCode);
                if (typeof count !== 'number') {
                    count = 1;
                } else {
                    count++;
                }
                repeatCount = count;
                KeyInputHandler.repeatCounter.set(keyCode, count);
            }
        } else if (keyboardEvent.type === 'keyup') {
            action = KeyEvent.ACTION_UP;
            KeyInputHandler.repeatCounter.delete(keyCode);
            for (const [, held] of receivers) held.delete(code);
        } else {
            return;
        }
        const metaState =
            (keyboardEvent.getModifierState('Alt') ? KeyEvent.META_ALT_ON : 0) |
            (keyboardEvent.getModifierState('Shift') ? KeyEvent.META_SHIFT_ON : 0) |
            (keyboardEvent.getModifierState('Control') ? KeyEvent.META_CTRL_ON : 0) |
            (keyboardEvent.getModifierState('Meta') ? KeyEvent.META_META_ON : 0) |
            (keyboardEvent.getModifierState('CapsLock') ? KeyEvent.META_CAPS_LOCK_ON : 0) |
            (keyboardEvent.getModifierState('ScrollLock') ? KeyEvent.META_SCROLL_LOCK_ON : 0) |
            (keyboardEvent.getModifierState('NumLock') ? KeyEvent.META_NUM_LOCK_ON : 0);

        const controlMessage: KeyCodeControlMessage = new KeyCodeControlMessage(
            action,
            keyCode,
            repeatCount,
            metaState,
        );
        for (const [listener] of receivers) listener.onKeyEvent(controlMessage);
        event.preventDefault();
    };
    /** The window or the page is left with keys down: another window gets their releases. */
    private static readonly onBlur = (): void => {
        KeyInputHandler.releaseAll();
    };
    private static readonly onVisibilityChange = (): void => {
        if (document.visibilityState === 'hidden') KeyInputHandler.releaseAll();
    };
    private static attachListeners(): void {
        document.body.addEventListener('keydown', this.handler);
        document.body.addEventListener('keyup', this.handler);
        window.addEventListener('blur', this.onBlur);
        document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
    private static detachListeners(): void {
        document.body.removeEventListener('keydown', this.handler);
        document.body.removeEventListener('keyup', this.handler);
        window.removeEventListener('blur', this.onBlur);
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
        // Their releases are no longer seen, so what is left here would be stale.
        this.repeatCounter.clear();
    }
    /**
     * Send the listeners the release of every key they were told is down, for
     * when the page is about to take the keyboard and the real releases will not
     * get here. Returns those keys by `KeyboardEvent.code`: the user may still
     * be holding them.
     */
    public static releaseAll(): string[] {
        const codes = new Set<string>();
        this.repeatCounter.clear();
        for (const [listener, held] of this.listeners) {
            for (const code of held.keys()) codes.add(code);
            this.release(listener);
        }
        return [...codes];
    }
    /**
     * Send `listener` the release of every key it was told is down, for when its
     * connection is about to end. Whatever the user still holds is over for it.
     */
    public static release(listener: KeyEventListener): void {
        const held = this.listeners.get(listener);
        if (!held) return;
        const keyCodes = [...held.values()];
        held.clear();
        for (const keyCode of keyCodes) {
            listener.onKeyEvent(new KeyCodeControlMessage(KeyEvent.ACTION_UP, keyCode, 0, 0));
        }
    }
    public static addEventListener(listener: KeyEventListener): void {
        if (!this.listeners.size) {
            this.attachListeners();
        }
        if (!this.listeners.has(listener)) this.listeners.set(listener, new Map());
    }
    /** Stop forwarding to `listener`, after the release of every key it was told is down. */
    public static removeEventListener(listener: KeyEventListener): void {
        this.release(listener);
        this.listeners.delete(listener);
        if (!this.listeners.size) {
            this.detachListeners();
        }
    }
}
