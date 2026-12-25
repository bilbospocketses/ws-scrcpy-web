/** A download or an upload that did not work. */
export interface TransferFailure {
    kind: 'download' | 'upload';
    name: string;
    reason: string;
}

/** With more names the footer would push the list away; the console has them all. */
const MAX_NAMES = 5;

function describeKind(kind: TransferFailure['kind'], failures: TransferFailure[]): string {
    const names = new Map<string, string[]>();
    for (const { name, reason } of failures.slice(0, MAX_NAMES)) {
        names.set(reason, [...(names.get(reason) ?? []), name]);
    }
    const what = failures.length === 1 ? `${kind} failed` : `${failures.length} ${kind}s failed`;
    const why = [...names].map(([reason, of]) => `${of.join(', ')}: ${reason}`).join('; ');
    const more = failures.length > MAX_NAMES ? ` (+${failures.length - MAX_NAMES} more)` : '';
    return `${what}: ${why}${more}`;
}

/**
 * The file browser's footer text for the transfers that failed, since the last time
 * that none was running. All of them count and are named: one name alone would read as
 * if the others had worked, and who believes that deletes files that were never saved.
 */
export function describeTransferFailures(failures: TransferFailure[]): string {
    return (['download', 'upload'] as const)
        .map((kind) => [kind, failures.filter((failure) => failure.kind === kind)] as const)
        .filter(([, ofKind]) => ofKind.length > 0)
        .map(([kind, ofKind]) => describeKind(kind, ofKind))
        .join(' \u00b7 ');
}
