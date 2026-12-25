/**
 * What a phone's shell does with the commands the app sends about one setting:
 * read it, write it, delete it, and put it back only if it still reads 7. Gives
 * the output and the value the phone has afterwards. A command of any other form
 * throws, so a fake phone cannot quietly accept what a real one might not.
 */
export const SETTING = 'stay_on_while_plugged_in';
export const GET = `settings get global ${SETTING}`;
export const ON = `settings put global ${SETTING} 7`;

/** The one command that puts `original` back; `null` stands for a setting that was never set. */
export function restore(original: string): string {
    const write =
        original === 'null' ? `settings delete global ${SETTING}` : `settings put global ${SETTING} ${original}`;
    return `[ "$(${GET})" = 7 ] && ${write}; ${GET}`;
}

/** Whether `cmd` is one of these at all; everything else is for another fake to answer. */
export function isAboutSetting(cmd: string): boolean {
    return cmd.includes(SETTING);
}

export function onPhone(cmd: string, value: string): { output: string; value: string } {
    if (cmd === GET) return { output: `${value}\n`, value };
    const put = new RegExp(`^settings put global ${SETTING} (\\d+)$`).exec(cmd);
    if (put) return { output: '', value: put[1]! };
    if (cmd === `settings delete global ${SETTING}`) {
        return { output: `Deleted ${value === 'null' ? 0 : 1} rows\n`, value: 'null' };
    }
    const guarded = /^\[ "\$\((.+?)\)" = 7 \] && (.+?); (.+)$/.exec(cmd);
    if (guarded && guarded[1] === GET && guarded[3] === GET) {
        const written = value === '7' ? onPhone(guarded[2]!, value) : { output: '', value };
        return { output: `${written.output}${written.value}\n`, value: written.value };
    }
    throw new Error(`the fake phone does not know this command: ${cmd}`);
}
