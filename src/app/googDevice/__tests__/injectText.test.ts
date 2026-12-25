import { describe, expect, it } from 'vitest';
import { keyEvents, nextPiece, PIECE_MAX_BYTES, typeableText, unsupportedCharacters } from '../injectText';

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** `text` in the pieces it is sent in, each with room for `maxKeyEvents`: the way the server types it, unless said. */
function pieces(text: string, maxKeyEvents = Number.POSITIVE_INFINITY, splitsPercentS = true): string[] {
    const found: string[] = [];
    for (let rest = text; rest; rest = rest.slice(found.at(-1)!.length)) {
        found.push(nextPiece(rest, { maxKeyEvents, splitsPercentS }));
    }
    return found;
}

describe('nextPiece', () => {
    it('sends short text as one piece, and nothing for empty text', () => {
        expect(pieces('hello')).toEqual(['hello']);
        expect(nextPiece('', { maxKeyEvents: 100, splitsPercentS: true })).toBe('');
    });

    it('fills each piece to exactly 300 bytes when the field is fast', () => {
        expect(PIECE_MAX_BYTES).toBe(300);
        expect(pieces('a'.repeat(300))).toEqual(['a'.repeat(300)]);
        expect(pieces('a'.repeat(301))).toEqual(['a'.repeat(300), 'a']);
    });

    it.each([
        ['2-byte characters', 'é', 2],
        ['3-byte characters', '€', 3],
        ['4-byte characters (surrogate pairs)', '😀', 4],
    ])('never splits inside a character: %s', (_name, character, size) => {
        expect(bytes(character)).toBe(size);
        // One leading byte, so the 300-byte boundary falls inside a character.
        const text = `a${character.repeat(400)}`;

        const found = pieces(text);

        expect(found.length).toBeGreaterThan(1);
        expect(found.join('')).toBe(text);
        for (const piece of found) {
            expect(bytes(piece)).toBeLessThanOrEqual(300);
            // A pair cut in half would encode as U+FFFD instead of coming back whole.
            expect(new TextDecoder().decode(new TextEncoder().encode(piece))).toBe(piece);
        }
        // As full as whole characters allow, so a paste takes no more messages than it needs.
        for (const piece of found.slice(0, -1)) expect(bytes(piece)).toBeGreaterThan(300 - size);
    });

    it('counts key events, not characters', () => {
        expect(pieces('abcdef', 6)).toEqual(['abc', 'def']);
        // Shift goes down and up around each of these.
        expect(pieces('ABCD', 8)).toEqual(['AB', 'CD']);
        // A dead key and a letter each.
        expect(pieces('éééé', 16)).toEqual(['éé', 'éé']);
    });

    it('ends between % and s, which the device types with a command of its own each', () => {
        expect(pieces('100%sure')).toEqual(['100%', 'sure']);
        expect(pieces('%s%s')).toEqual(['%', 's%', 's']);
        expect(pieces('%%s % s %S')).toEqual(['%%', 's % s %S']);
        // Not for scrcpy, which takes the characters as they are.
        expect(pieces('100%sure %s', Number.POSITIVE_INFINITY, false)).toEqual(['100%sure %s']);
    });

    it('takes one character where even that is too much, so that it always gets on', () => {
        expect(pieces('éA', 1)).toEqual(['é', 'A']);
    });
});

describe('keyEvents', () => {
    // Down and up for each key; Android presses shift and alt as keys of their own.
    it.each([
        ['a', 2],
        ['7', 2],
        [' ', 2],
        ['\n', 2],
        ['A', 4],
        ['?', 4],
        ['ß', 4],
        ['Ç', 6],
        // The dead key with alt and shift, the most any accent takes, and the letter.
        ['é', 8],
        ['É', 10],
        ['ḉ', 10],
        ['Ḉ', 12],
    ])('%j is at most %i', (character, events) => {
        expect(keyEvents(character)).toBe(events);
    });
});

describe('letters pasted as a base letter and a combining accent', () => {
    // How macOS file names and some programs write them; two characters for the device.
    const DECOMPOSED = 'cafe\u0301';

    it('are sent as the one letter that has keys, and not warned about', () => {
        expect(typeableText(DECOMPOSED)).toBe('caf\u00e9');
        expect(unsupportedCharacters(DECOMPOSED)).toEqual([]);
    });

    it('are warned about, and lose the accent, when there is no such letter', () => {
        // q with an acute accent exists only as two characters. The accent alone is a dead key: it would land on
        // the next letter.
        expect(unsupportedCharacters('q\u0301a')).toEqual(['\u0301']);
        expect(typeableText('q\u0301a')).toBe('qa');
    });

    it('count towards the 300 bytes as what is sent', () => {
        // 3 bytes each as pasted, 2 as sent: 150 of them fill one message.
        expect(pieces(typeableText('e\u0301'.repeat(150)))).toEqual(['\u00e9'.repeat(150)]);
        expect(pieces(typeableText('e\u0301'.repeat(151)))).toEqual(['\u00e9'.repeat(150), '\u00e9']);
    });
});

describe('unsupportedCharacters', () => {
    it('accepts printable ASCII, tab and newline', () => {
        let ascii = '\t\n';
        for (let code = 0x20; code <= 0x7e; code++) ascii += String.fromCharCode(code);
        expect(unsupportedCharacters(ascii)).toEqual([]);
        expect(typeableText(ascii)).toBe(ascii);
    });

    it('accepts the accented letters made with a dead key, and those with a key of their own', () => {
        expect(unsupportedCharacters('àÉîõÜÿŃẅẗḉ çÇß')).toEqual([]);
        expect(typeableText('àÉîõÜÿŃẅẗḉ çÇß')).toBe('àÉîõÜÿŃẅẗḉ çÇß');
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
    ])('reports %s, and it is left out', (_name, character) => {
        expect(unsupportedCharacters(`a${character}b`)).toEqual([character]);
        expect(typeableText(`a${character}b`)).toBe('ab');
    });

    it('lists each character once, in the order it first appears', () => {
        expect(unsupportedCharacters('5€ or £4, not €3 😀😀')).toEqual(['€', '£', '😀']);
    });
});
