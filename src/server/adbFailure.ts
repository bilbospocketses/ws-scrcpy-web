import { AdbExecError } from './AdbClient';

/** What `execFile` puts on its errors, as far as it is read here. */
interface CommandFailure {
    message?: string;
    stderr?: string | Buffer;
    syscall?: string;
}

/** What went wrong with the command itself: `AdbClient` wraps it. */
function commandFailure(error: unknown): CommandFailure {
    const inner = error instanceof AdbExecError ? error.cause : error;
    return typeof inner === 'object' && inner !== null ? inner : {};
}

/** What the device, or adb, wrote about a command that failed. Not what adb says about starting its own server. */
export function adbErrorLines(error: unknown): string[] {
    return String(commandFailure(error).stderr ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('* '));
}

/**
 * Why a command failed, for the user. An `AdbExecError`'s message is for the log:
 * it holds the command and this server's paths. `adb push` names the server's copy
 * of the file, and the target the user already sees, before its reason.
 */
export function adbFailureReason(error: unknown): string {
    const kind = error instanceof AdbExecError ? error.kind : undefined;
    // What a command wrote before it was stopped is not why.
    if (kind === 'timeout') return 'the device did not answer in time';
    if (kind === 'stopped') return 'adb is stopped while the server shuts down or an update replaces files';
    const { message, syscall } = commandFailure(error);
    if (kind === 'spawn' || syscall?.startsWith('spawn')) return 'adb could not be started';
    const said = adbErrorLines(error)[0];
    if (said !== undefined) return said.replace(/^adb: error: failed to copy '.*' to '.*?': /, '');
    // `execFile` starts the message of a command that exited with the command.
    if (message !== undefined) return message.startsWith('Command failed') ? 'adb gave no reason' : message;
    return error instanceof Error ? 'adb gave no reason' : String(error);
}
