import { StringDecoder } from 'string_decoder';

/** An escape sequence that has not ended after this much output is not worth waiting for. */
const MAX_UNFINISHED = 4 * 1024;

/** How adb's own lines about starting its server begin, for example `* daemon started successfully`. */
const ADB_DAEMON_LINE = '* daemon';

// A sequence ends with its last character, or where CAN, SUB or the next ESC cuts it off.
// CSI: colors, cursor. OSC: the window title; also ended by BEL. DCS, SOS, PM, APC: strings. Then the short ones.
const FINISHED_SEQUENCE =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what sequences are made of
    /\x1b(?:\[[0-?]*[ -/]*(?:[@-~\x18\x1a]|(?=\x1b))|\][^\x07\x18\x1a\x1b]*(?:[\x07\x18\x1a]|\x1b\\|(?=\x1b[^\\]))|[PX^_][^\x18\x1a\x1b]*(?:[\x18\x1a]|\x1b\\|(?=\x1b[^\\]))|[ -/]*(?:[0-OQ-WYZ\\`-~\x18\x1a]|(?=\x1b)))/g;
const UNFINISHED_SEQUENCE =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: as above
    /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x18\x1a\x1b]*\x1b?|[PX^_][^\x18\x1a\x1b]*\x1b?|[ -/]*)$/;

/** What a sequence leaves in the text: a cursor that moves to another line or column still separates words. */
function sequenceToText(sequence: string): string {
    if (/^.(?:\[.*[EFHdf]|[DEM])$/s.test(sequence)) {
        return '\n';
    }
    return /^.\[.*[CG`]$/s.test(sequence) ? ' ' : '';
}

/**
 * Finds the first text that a device prints into a terminal. Not text: blanks,
 * control codes, escape sequences, and adb's own lines about starting its
 * server, which come before adb has reached the device. Output may be cut
 * anywhere, so what is still undecided at its end is kept for the next piece.
 */
export class FirstText {
    private readonly decoder = new StringDecoder('utf8');
    /** An escape sequence that has begun. */
    private unfinished = '';
    /** The current line, as far as it could still be one of adb's. */
    private line = '';

    /** Whether the text has begun, or there is no point in waiting for it any longer. */
    public begunBy(data: string | Buffer): boolean {
        const decoded = typeof data === 'string' ? data : this.decoder.write(data);
        // The C1 codes are the one-character forms of ESC and the character 0x40 below them.
        const output = decoded.replace(
            /[\u0080-\u009f]/g,
            (c1) => `\x1b${String.fromCharCode(c1.charCodeAt(0) - 0x40)}`,
        );
        const text = (this.unfinished + output).replace(FINISHED_SEQUENCE, sequenceToText);
        this.unfinished = UNFINISHED_SEQUENCE.exec(text)?.[0] ?? '';
        if (this.unfinished.length >= MAX_UNFINISHED) {
            return true;
        }
        const lines = (this.line + text.slice(0, text.length - this.unfinished.length)).split(/[\r\n]/);
        // biome-ignore lint/suspicious/noControlCharactersInRegex: control codes are not text
        const [last = '', ...ended] = lines.map((line) => line.replace(/[\x00-\x1f\x7f]/g, '').trimStart()).reverse();
        const mayBeAdb = last.startsWith(ADB_DAEMON_LINE) || ADB_DAEMON_LINE.startsWith(last);
        this.line = last.slice(0, ADB_DAEMON_LINE.length);
        return !mayBeAdb || ended.some((line) => line !== '' && !line.startsWith(ADB_DAEMON_LINE));
    }
}
