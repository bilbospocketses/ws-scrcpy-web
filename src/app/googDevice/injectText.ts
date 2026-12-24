/**
 * What scrcpy's inject-text control message can carry, and how much at a time.
 *
 * The server turns each character into key events with Android's virtual key map
 * (`Controller.injectText`). A character the map has no key for is skipped, and
 * the client is never told.
 */

/** scrcpy's own limit for one inject-text message (`INJECT_TEXT_MAX_LENGTH`), in UTF-8 bytes. */
export const INJECT_TEXT_MAX_BYTES = 300;

/**
 * Letters outside ASCII that arrive: those scrcpy decomposes into a dead key and
 * a base letter (`KeyComposition.java`, one line per accent, in its order), and
 * the three with a key of their own in Android's `Virtual.kcm`.
 */
const SUPPORTED_LETTERS: ReadonlySet<string> = new Set([
    ...'ÀÈÌÒÙàèìòùǸǹẀẁỲỳ',
    ...'ÁÉÍÓÚÝáéíóúýĆćĹĺŃńŔŕŚśŹźǴǵḈḉḰḱḾḿṔṕẂẃ',
    ...'ÂÊÎÔÛâêîôûĈĉĜĝĤĥĴĵŜŝŴŵŶŷẐẑ',
    ...'ÃÑÕãñõĨĩŨũẼẽỸỹ',
    ...'ÄËÏÖÜäëïöüÿŸḦḧẄẅẌẍẗ',
    ...'çÇß',
]);

function isSupported(character: string): boolean {
    return (
        (character >= ' ' && character <= '~') ||
        character === '\n' ||
        character === '\t' ||
        SUPPORTED_LETTERS.has(character)
    );
}

/**
 * `text` as it is sent: a letter written as a base letter and a combining accent,
 * as in macOS file names, becomes the one character scrcpy has keys for. What is
 * checked and what is sent both go through here, so that they agree.
 */
function composed(text: string): string {
    return text.normalize('NFC');
}

/** The characters of `text` that will probably not arrive, each once, in order of appearance. */
export function unsupportedCharacters(text: string): string[] {
    return [...new Set(composed(text))].filter((character) => !isSupported(character));
}

function utf8Length(character: string): number {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x80) return 1;
    if (codePoint < 0x800) return 2;
    return codePoint < 0x10000 ? 3 : 4;
}

/**
 * Split `text` into pieces of at most `INJECT_TEXT_MAX_BYTES`, in order, each
 * ending on a whole character: iterating a string yields code points, so a
 * surrogate pair is never cut in half.
 */
export function splitForInjection(text: string): string[] {
    const pieces: string[] = [];
    let piece = '';
    let size = 0;
    for (const character of composed(text)) {
        const length = utf8Length(character);
        if (size + length > INJECT_TEXT_MAX_BYTES) {
            pieces.push(piece);
            piece = '';
            size = 0;
        }
        piece += character;
        size += length;
    }
    if (piece) pieces.push(piece);
    return pieces;
}
