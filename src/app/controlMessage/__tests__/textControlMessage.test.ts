import { describe, expect, it } from 'vitest';
import { ControlMessage } from '../ControlMessage';
import { TextControlMessage } from '../TextControlMessage';

describe('TextControlMessage — scrcpy inject-text encoding', () => {
    it('is TYPE_INJECT_TEXT (1)', () => {
        expect(ControlMessage.TYPE_TEXT).toBe(1);
        expect(new TextControlMessage('a').type).toBe(1);
    });

    it('encodes type, a 4-byte big-endian length and UTF-8 text', () => {
        // 'aé' is 3 UTF-8 bytes: 61 c3 a9
        expect(Array.from(new TextControlMessage('aé').toUint8Array())).toEqual([1, 0, 0, 0, 3, 0x61, 0xc3, 0xa9]);
    });

    it('encodes empty text as type + zero length', () => {
        expect(Array.from(new TextControlMessage('').toUint8Array())).toEqual([1, 0, 0, 0, 0]);
    });

    it('round-trips the text in toJSON', () => {
        expect(new TextControlMessage('hello').toJSON()).toEqual({ type: 1, text: 'hello' });
    });
});
