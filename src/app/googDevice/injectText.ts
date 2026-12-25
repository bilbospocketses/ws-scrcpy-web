/**
 * Which characters can be typed on the device, and how much goes out at a time.
 *
 * The device turns each character into key events with Android's virtual key
 * map. One the map has no key for cannot be typed.
 */

/**
 * The longest text the dialog takes, in characters: some 40 minutes in a slow
 * field. The one place to change it.
 */
export const MAX_TEXT_LENGTH = 100_000;

/** The longest piece sent at once, in UTF-8 bytes; two to seven seconds of typing in the fields measured. */
export const PIECE_MAX_BYTES = 300;

/** The accented letters typed as a dead key and the letter; the dead keys are those of Android's `Virtual.kcm`. */
const DEAD_KEY_LETTERS: ReadonlySet<string> = new Set([
    ...'ÀÈÌÒÙàèìòùǸǹẀẁỲỳ',
    ...'ÁÉÍÓÚÝáéíóúýĆćĹĺŃńŔŕŚśŹźǴǵḈḉḰḱḾḿṔṕẂẃ',
    ...'ÂÊÎÔÛâêîôûĈĉĜĝĤĥĴĵŜŝŴŵŶŷẐẑ',
    ...'ÃÑÕãñõĨĩŨũẼẽỸỹ',
    ...'ÄËÏÖÜäëïöüÿŸḦḧẄẅẌẍẗ',
]);

/** The letters outside ASCII that have a key of their own there. */
const OWN_KEY_LETTERS: ReadonlySet<string> = new Set('çÇß');

function isSupported(character: string): boolean {
    return (
        (character >= ' ' && character <= '~') ||
        character === '\n' ||
        character === '\t' ||
        DEAD_KEY_LETTERS.has(character) ||
        OWN_KEY_LETTERS.has(character)
    );
}

/**
 * `text` with a letter written as a base letter and a combining accent, as in
 * macOS file names, made the one character that can be typed. What is checked
 * and what is sent both go through here, so that they agree.
 */
function composed(text: string): string {
    return text.normalize('NFC');
}

/** The characters of `text` that cannot be typed, each once, in order of appearance. */
export function unsupportedCharacters(text: string): string[] {
    return [...new Set(composed(text))].filter((character) => !isSupported(character));
}

/** What is typed for `text`: all of it but the characters above. */
export function typeableText(text: string): string {
    return [...composed(text)].filter(isSupported).join('');
}

/**
 * How many key events Android makes of one character, at most: a press and a
 * release for the key, for shift, for alt, and all that again for a dead key.
 */
export function keyEvents(character: string): number {
    if (DEAD_KEY_LETTERS.has(character)) {
        const letter = character.normalize('NFD').slice(0, -1).normalize('NFC');
        return 6 + keyEvents(letter);
    }
    if (character === 'Ç') return 6;
    return /[a-z0-9 \n\t,./;'[\]\\`=-]/.test(character) ? 2 : 4;
}

function utf8Length(character: string): number {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x80) return 1;
    if (codePoint < 0x800) return 2;
    return codePoint < 0x10000 ? 3 : 4;
}

/** Both have to be said: the two ways a text goes out differ in both. */
export interface PieceLimits {
    /** The most key events in the piece. */
    maxKeyEvents: number;
    /**
     * Whether the piece also ends between `%` and `s`. The server types these with
     * two commands, and where a command starts slowly, a row of them would make one
     * piece take so long that the field looked slow. scrcpy takes them as they are.
     */
    splitsPercentS: boolean;
}

/**
 * The beginning of `text` to send next: at most `PIECE_MAX_BYTES` and within
 * `limits`, but always one character. It ends on a whole character: iterating a
 * string yields code points, so a surrogate pair is never cut.
 */
export function nextPiece(text: string, { maxKeyEvents, splitsPercentS }: PieceLimits): string {
    let piece = '';
    let size = 0;
    let events = 0;
    for (const character of text) {
        size += utf8Length(character);
        events += keyEvents(character);
        const isFull = size > PIECE_MAX_BYTES || events > maxKeyEvents;
        const isInPercentS = splitsPercentS && character === 's' && piece.endsWith('%');
        if (piece && (isFull || isInPercentS)) break;
        piece += character;
    }
    return piece;
}
