// src/app/googDevice/UhidKeyboardHandler.ts

import { CODE_TO_HID, MODIFIER_CODES } from './hid-usage-tables';
import type { UhidManager } from './UhidManager';

export class UhidKeyboardHandler {
    /** Every handler listening on this page: one per stream with UHID input on. */
    private static readonly attached = new Set<UhidKeyboardHandler>();

    /**
     * How many handlers are attached. A handler left behind by its stream sends
     * nothing, so nothing else shows that it was never let go.
     */
    static get attachedCount(): number {
        return UhidKeyboardHandler.attached.size;
    }

    /**
     * Release every key any stream's device has down, for when the page is about
     * to take the keyboard and the real releases will not get here. Returns
     * those keys by `KeyboardEvent.code`, each once: the user may still be
     * holding them.
     */
    static releaseAll(): string[] {
        const held = new Set<string>();
        for (const handler of UhidKeyboardHandler.attached) {
            for (const code of handler.heldCodes) held.add(code);
            handler.releaseHeld();
        }
        return [...held];
    }

    private pressedKeys = new Set<number>();
    private modifierState = 0;
    /** What `pressedKeys` and `modifierState` hold, by `KeyboardEvent.code`. */
    private heldCodes = new Set<string>();

    constructor(private readonly manager: UhidManager) {
        this.onKeyDown = this.onKeyDown.bind(this);
        this.onKeyUp = this.onKeyUp.bind(this);
        this.releaseHeld = this.releaseHeld.bind(this);
        this.onVisibilityChange = this.onVisibilityChange.bind(this);
    }

    attach(): void {
        document.addEventListener('keydown', this.onKeyDown);
        document.addEventListener('keyup', this.onKeyUp);
        // The window or the page is left with keys down: another window gets their releases.
        window.addEventListener('blur', this.releaseHeld);
        document.addEventListener('visibilitychange', this.onVisibilityChange);
        UhidKeyboardHandler.attached.add(this);
    }

    detach(): void {
        document.removeEventListener('keydown', this.onKeyDown);
        document.removeEventListener('keyup', this.onKeyUp);
        window.removeEventListener('blur', this.releaseHeld);
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
        UhidKeyboardHandler.attached.delete(this);
        this.sendEmptyReport();
    }

    private releaseHeld(): void {
        if (this.heldCodes.size > 0) this.sendEmptyReport();
    }

    private onVisibilityChange(): void {
        if (document.visibilityState === 'hidden') this.releaseHeld();
    }

    private sendEmptyReport(): void {
        this.pressedKeys.clear();
        this.modifierState = 0;
        this.heldCodes.clear();
        this.sendReport();
    }

    /**
     * Whether a repeat or a release belongs to a press this device was not told
     * of, or was told is over. The same rule as `KeyInputHandler`'s.
     */
    private isStale(event: KeyboardEvent): boolean {
        return (event.repeat || event.type === 'keyup') && !this.heldCodes.has(event.code);
    }

    private onKeyDown(event: KeyboardEvent): void {
        event.preventDefault();
        if (this.isStale(event)) return;

        const modBit = MODIFIER_CODES[event.code];
        if (modBit) {
            this.modifierState |= modBit;
            this.heldCodes.add(event.code);
            this.sendReport();
            return;
        }

        const hid = CODE_TO_HID[event.code];
        if (hid && !this.pressedKeys.has(hid)) {
            this.pressedKeys.add(hid);
            this.heldCodes.add(event.code);
            this.sendReport();
        }
    }

    private onKeyUp(event: KeyboardEvent): void {
        event.preventDefault();
        if (this.isStale(event)) return;
        this.heldCodes.delete(event.code);

        const modBit = MODIFIER_CODES[event.code];
        if (modBit) {
            this.modifierState &= ~modBit;
            this.sendReport();
            return;
        }

        const hid = CODE_TO_HID[event.code];
        if (hid) {
            this.pressedKeys.delete(hid);
            this.sendReport();
        }
    }

    private sendReport(): void {
        const keycodes = Array.from(this.pressedKeys).slice(0, 6);
        this.manager.sendKeyReport(this.modifierState, keycodes);
    }
}
