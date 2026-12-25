import { PROTECTED_ROOTS, shArg } from '../security/deviceInput';

const DELETED = 'deleted';
const PROTECTED = 'protected ';
const UNKNOWN = 'unknown';

/**
 * The shell command that deletes one path on the device, unless its real path, with
 * every link on the way followed, is a protected root: `/proc/self/root/data` is
 * `/data`. The path is one that `assertDeletablePaths` let through.
 *
 * The shell goes into the folder that holds the item, asks the kernel where that is,
 * and deletes the item from there by its bare name. So the folder that was checked is
 * the folder that is deleted from: it stays the shell's own, whatever is moved or
 * linked in its place meanwhile. `pwd -P` would not do, because Android's shell works
 * it out from the path again. The item itself is not followed: a link to a root is
 * only a link, and `rm` removes that.
 *
 * What it says comes on one stream and with exit code 0, because an Android before 7
 * has neither a second stream nor an exit code to tell: the last line is `deleted`,
 * or `deleteFailure` tells why not.
 */
export function deleteCommand(path: string): string {
    const slash = path.lastIndexOf('/');
    const folder = shArg(path.slice(0, slash) || '/');
    const name = path.slice(slash + 1);
    const roots = [...PROTECTED_ROOTS].map(shArg).join('|');
    return [
        `{ cd ${folder} && {`,
        // The dot keeps a line break that the folder's name ends in from being trimmed.
        `d=$(readlink /proc/self/cwd; echo .); d=\${d%?.}; case "$d" in /) d=;; /*) ;; *) echo ${UNKNOWN}; exit 0;; esac;`,
        `case "$d"/${shArg(name)} in`,
        `${roots}) echo ${PROTECTED}"$d"/${shArg(name)};;`,
        // `./` for a name that starts with a dash.
        `*) rm -rf ${shArg(`./${name}`)} && echo ${DELETED};;`,
        'esac; }; } 2>&1 || true',
    ].join(' ');
}

/** Why `deleteCommand` did not delete the path, from what it said; nothing if it did. Anything but its yes is a no. */
export function deleteFailure(path: string, answer: string): string | undefined {
    const lines = answer.split('\n').map((line) => line.replace(/\r+$/, ''));
    if (lines.at(-1) === DELETED) return undefined;
    if (answer.startsWith(PROTECTED)) {
        return `refusing to delete a protected root: ${answer.slice(PROTECTED.length)}`;
    }
    if (answer === '' || lines[0] === UNKNOWN) {
        return 'refused: the device did not say where this folder really is';
    }
    // The path is shown beside the reason, so only the reason: not the shell, the command and the name again.
    const slash = path.lastIndexOf('/');
    for (const before of [`rm: ./${path.slice(slash + 1)}: `, `cd: ${path.slice(0, slash)}: `]) {
        const at = answer.indexOf(before);
        if (at >= 0) return answer.slice(at + before.length).split('\n')[0]!;
    }
    return lines[0]!;
}
