import { MOUNT_FOLDERS, PROTECTED_ROOTS, refuseRoot, refuseVolume, shArg } from '../security/deviceInput';

const DELETED = 'deleted';
const PROTECTED = 'protected ';
const VOLUME = 'volume ';
const UNKNOWN = 'unknown';
/** The connection ended before the command did, which always says something. */
export const NO_ANSWER = 'the device gave no answer; part of it may be deleted';
/** The number of a user of the phone, one to five digits, as patterns of the shell's `case`. */
const USER = [1, 2, 3, 4, 5].map((digits) => '[0-9]'.repeat(digits)).join('|');

/**
 * The shell command that deletes one path on the device, unless its real path, with
 * every link on the way followed, is a protected root or a whole SD card:
 * `/proc/self/root/data` is `/data`. The path is one that `assertDeletablePaths` let
 * through, and the rules are the same.
 *
 * The shell goes into the folder that holds the item, asks the kernel where that is,
 * and deletes the item from there by its bare name. So the folder that was checked is
 * the folder that is deleted from: it stays the shell's own, whatever is moved or
 * linked in its place meanwhile. `pwd -P` would not do, because Android's shell works
 * it out from the path again. The item itself is not followed: a link to a root or a
 * card is only a link, and `rm` removes that.
 *
 * Before the path is looked up, each part of it that is the number of a user becomes
 * 0, as in `PROTECTED_ROOTS`. Part by part, because in a pattern for the whole path a
 * `*` would match a slash too, and with it every file below; and in the list each user
 * would make it longer than the 4096 bytes that an Android before 7 takes.
 *
 * What it says comes on one stream and with exit code 0, because an Android before 7
 * has neither a second stream nor an exit code to tell: a refusal, or `deleted` as the
 * last line, or `deleteFailure` tells why not.
 */
export function deleteCommand(path: string): string {
    const slash = path.lastIndexOf('/');
    const folder = shArg(path.slice(0, slash) || '/');
    const name = path.slice(slash + 1);
    const roots = [...PROTECTED_ROOTS].map(shArg).join('|');
    const folders = [...MOUNT_FOLDERS].map(shArg).join('|');
    return [
        `{ cd ${folder} && {`,
        // The dot keeps a line break that the folder's name ends in from being trimmed.
        `d=$(readlink /proc/self/cwd; echo .); d=\${d%?.}; case "$d" in /) d=;; /*) ;; *) echo ${UNKNOWN}; exit 0;; esac;`,
        // r is the real path, n the same with each user as 0, and w why it is refused.
        `r="$d"/${shArg(name)}; s=\${r#/}/; n=; w=;`,
        `while [ -n "$s" ]; do p=\${s%%/*}; s=\${s#*/}; case "$p" in ${USER}) p=0;; esac; n="$n/$p"; done;`,
        `case "\${n%/*}" in ${folders}) w=${VOLUME.trim()};; esac;`,
        `case "$n" in ${roots}) w=${PROTECTED.trim()};;`,
        // Without what comes before it, up to the card's own folder: that has any name.
        `/mnt/expand/*) case "\${n#/mnt/expand/*/}" in media|media/0) w=${VOLUME.trim()};; esac;; esac;`,
        // `./` for a name that starts with a dash.
        `case "$w" in '') rm -rf ${shArg(`./${name}`)} && echo ${DELETED};; *) echo "$w $r";; esac;`,
        '}; } 2>&1 || true',
    ].join(' ');
}

/** Why `deleteCommand` did not delete the path, from what it said; nothing if it did. Anything but its yes is a no. */
export function deleteFailure(path: string, answer: string): string | undefined {
    // Before the yes: the name in a refusal can have a line `deleted` of its own.
    if (answer.startsWith(PROTECTED)) return refuseRoot(answer.slice(PROTECTED.length));
    if (answer.startsWith(VOLUME)) return refuseVolume(answer.slice(VOLUME.length));
    const lines = answer.split('\n').map((line) => line.replace(/\r+$/, ''));
    if (lines.at(-1) === DELETED) return undefined;
    if (answer === '') return NO_ANSWER;
    if (lines[0] === UNKNOWN) {
        return 'refused: the device did not say where this folder really is';
    }
    // The path is shown beside the reason, so only the reason: not the shell, the command and the name again.
    const slash = path.lastIndexOf('/');
    for (const before of [`rm: ./${path.slice(slash + 1)}: `, `cd: ${path.slice(0, slash)}: `]) {
        const at = answer.indexOf(before);
        if (at >= 0) return answer.slice(at + before.length).split('\n')[0]!;
    }
    // About something inside a folder: `rm` goes on with the rest after it.
    return lines[0]!.startsWith('rm: ') ? `${lines[0]}; the rest of it may be deleted` : lines[0]!;
}
