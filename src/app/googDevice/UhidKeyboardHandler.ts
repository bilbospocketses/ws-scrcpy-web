// src/app/googDevice/UhidKeyboardHandler.ts

import { CODE_TO_HID, MODIFIER_CODES } from './hid-usage-tables';
import type { UhidManager } from './UhidManager';

export class UhidKeyboardHandler {
    private pressedKeys = new Set<number>();
    private modifierState = 0;
    /** What `pressedKeys` and `modifierState` hold, by `KeyboardEvent.code`. */
    private heldCodes = new Set<string>();

    constructor(private readonly manager: UhidManager) {
        this.onKeyDown = this.onKeyDown.bind(this);
        this.onKeyUp = this.onKeyUp.bind(this);
    }

    attach(): void {
        document.addEventListener('keydown', this.onKeyDown);
        document.addEventListener('keyup', this.onKeyUp);
    }

    detach(): void {
        document.removeEventListener('keydown', this.onKeyDown);
        document.removeEventListener('keyup', this.onKeyUp);
        this.sendEmptyReport();
    }

    /**
     * Release every key the device has down, for when the page is about to take
     * the keyboard and the real releases will not get here. Returns those keys
     * by `KeyboardEvent.code`: the user may still be holding them.
     */
    releaseAll(): string[] {
        const held = [...this.heldCodes];
        if (held.length > 0) this.sendEmptyReport();
        return held;
    }

    private sendEmptyReport(): void {
        this.pressedKeys.clear();
        this.modifierState = 0;
        this.heldCodes.clear();
        this.sendReport();
    }

    private onKeyDown(event: KeyboardEvent): void {
        event.preventDefault();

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
