import { describe, expect, it } from 'vitest';
import { INJECT_TEXT_MAX_BYTES, splitForInjection, unsupportedCharacters } from '../injectText';

const bytes = (text: string): number => new TextEncoder().encode(text).length;

describe('splitForInjection', () => {
    it('sends short text as one piece, and nothing for empty text', () => {
        expect(splitForInjection('hello')).toEqual(['hello']);
        expect(splitForInjection('')).toEqual([]);
    });

    it("fills each piece to exactly scrcpy's 300-byte limit", () => {
        expect(INJECT_TEXT_MAX_BYTES).toBe(300);
        expect(splitForInjection('a'.repeat(300))).toEqual(['a'.repeat(300)]);
        expect(splitForInjection('a'.repeat(301))).toEqual(['a'.repeat(300), 'a']);
    });

    it.each([
        ['2-byte characters', 'é', 2],
        ['3-byte characters', '€', 3],
        ['4-byte characters (surrogate pairs)', '😀', 4],
    ])('never splits inside a character: %s', (_name, character, size) => {
        expect(bytes(character)).toBe(size);
        // One leading byte, so the 300-byte boundary falls inside a character.
        const text = `a${character.repeat(400)}`;

        const pieces = splitForInjection(text);

        expect(pieces.length).toBeGreaterThan(1);
        expect(pieces.join('')).toBe(text);
        for (const piece of pieces) {
            expect(bytes(piece)).toBeLessThanOrEqual(300);
            // A pair cut in half would encode as U+FFFD instead of coming back whole.
            expect(new TextDecoder().decode(new TextEncoder().encode(piece))).toBe(piece);
        }
        // As full as whole characters allow, so a paste takes no more messages than it needs.
        for (const piece of pieces.slice(0, -1)) expect(bytes(piece)).toBeGreaterThan(300 - size);
    });
});

describe('unsupportedCharacters', () => {
    it('accepts printable ASCII, tab and newline', () => {
        let ascii = '\t\n';
        for (let code = 0x20; code <= 0x7e; code++) ascii += String.fromCharCode(code);
        expect(unsupportedCharacters(ascii)).toEqual([]);
    });

    it('accepts the accented letters scrcpy decomposes, and those with a key of their own', () => {
        expect(unsupportedCharacters('àÉîõÜÿŃẅẗḉ çÇß')).toEqual([]);
    });

    it.each([
        ['euro', '€'],
        ['pound', '£'],
        ['curly double quote', '“'],
        ['curly apostrophe', '’'],
        ['long dash', '—'],
        ['no-break space', '\u00a0'],
        ['Cyrillic', 'ж'],
        ['emoji', '😀'],
        ['an accented letter outside the map', 'ő'],
        ['a control character', '\u0007'],
    ])('reports %s', (_name, character) => {
        expect(unsupportedCharacters(`a${character}b`)).toEqual([character]);
    });

    it('lists each character once, in the order it first appears', () => {
        expect(unsupportedCharacters('5€ or £4, not €3 😀😀')).toEqual(['€', '£', '😀']);
    });
});
