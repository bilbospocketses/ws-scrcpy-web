// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UhidManager } from '../UhidManager';
import { UhidMouseHandler } from '../UhidMouseHandler';

let canvas: HTMLCanvasElement;
let handler: UhidMouseHandler;
/** Every UHID mouse input message, as sent: type 13, device 2, four bytes of report. */
let sent: number[][];

function setLock(element: Element | null): void {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: element });
    document.dispatchEvent(new Event('pointerlockchange'));
}

beforeEach(() => {
    canvas = document.createElement('canvas');
    document.body.append(canvas);
    document.exitPointerLock = () => setLock(null);
    sent = [];
    const manager = new UhidManager((message) => {
        const bytes = [...message.toUint8Array()];
        if (bytes[0] === 13) sent.push(bytes);
    });
    manager.start();
    handler = new UhidMouseHandler(manager, canvas);
    handler.attach();
    setLock(canvas);
});

afterEach(() => {
    handler.detach();
    Reflect.deleteProperty(document, 'pointerLockElement');
    Reflect.deleteProperty(document, 'exitPointerLock');
    document.body.replaceChildren();
});

function mouse(type: 'mousedown' | 'mouseup', button: number): void {
    canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, button }));
}

describe('the bytes the device gets for each button', () => {
    const report = (buttons: number) => [13, 0, 2, 0, 4, buttons, 0, 0, 0];

    // HID counts left, right, middle, back, forward; the report declares those five.
    it.each([
        ['left', 0, 0b00001],
        ['middle', 1, 0b00100],
        ['right', 2, 0b00010],
        ['back', 3, 0b01000],
        ['forward', 4, 0b10000],
    ])('%s', (_name, button, bit) => {
        mouse('mousedown', button);
        expect(sent).toEqual([report(bit)]);
        mouse('mouseup', button);
        expect(sent).toEqual([report(bit), report(0)]);
    });

    it('left and right together, let go one after the other', () => {
        mouse('mousedown', 0);
        mouse('mousedown', 2);
        mouse('mouseup', 0);
        mouse('mouseup', 2);
        expect(sent).toEqual([report(0b01), report(0b11), report(0b10), report(0)]);
    });

    it('nothing for a sixth button, which the report has no room for', () => {
        mouse('mousedown', 5);
        mouse('mouseup', 5);
        expect(sent).toEqual([]);
    });
});
