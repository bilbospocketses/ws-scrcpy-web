import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { promisify } from 'util';

import AdbProtocol from '../../common/AdbProtocol';
import type { Multiplexer } from '../../packages/multiplexer/Multiplexer';
import type { FileStats } from '../../types/FileStats';
import { AdbClient, AdbExecError } from '../AdbClient';
import { AdbDaemonManager } from '../AdbDaemonManager';
import { adbErrorLines, adbFailureReason } from '../adbFailure';
import { Config } from '../Config';
import { Logger } from '../Logger';
import { shArg } from '../security/deviceInput';
import { describeError } from '../services/connectionGuard';

const execFileAsync = promisify(execFile);

const adbClient = new AdbClient(Config.getInstance().adbPath);

/**
 * The names in the output of `ls -1a`, exactly: a name may start or end with a
 * space, and a name cut short is the name of another file.
 *
 * A line can end in carriage returns that are not the name's. adb runs a command
 * without a terminal, so an Android with the shell protocol (7 and newer) adds
 * none; an older one runs it on a pseudo-terminal, which can add one to every line,
 * and adb.exe can add one more. They are on every line alike, so what all lines
 * have in common is dropped, and one that a name really ends in is kept: the
 * lines `.` and `..` have none of their own.
 */
function parseNames(output: string): string[] {
    const lines = output.split('\n').filter((line) => line.length > 0);
    const returns = (line: string): number => line.length - line.replace(/\r+$/, '').length;
    const added = lines.reduce((least, line) => Math.min(least, returns(line)), Number.POSITIVE_INFINITY);
    return lines.map((line) => line.slice(0, line.length - added)).filter((name) => name.length > 0);
}

interface RemoteStat {
    mode: number;
    size: number;
    mtime: number;
}

interface ListedEntry {
    own: RemoteStat;
    target?: RemoteStat | undefined;
    problem?: string;
    gone?: boolean;
}

/** The largest file that can be downloaded: the server holds all of it until it is sent. */
const MAX_DOWNLOAD = 50 * 1024 * 1024;
const TOO_BIG = 'files over 50 MB cannot be downloaded yet';

/** Of a name that is there, but that the device says nothing else about. */
const UNKNOWN: RemoteStat = { mode: 0, size: 0, mtime: 0 };

/** The mode for the first letter of `ls -l`. */
const LS_TYPES: Record<string, number> = {
    '-': 0o100644,
    d: 0o040755,
    l: 0o120777,
    b: 0o060600,
    c: 0o020600,
    p: 0o010600,
    s: 0o140600,
};

const isLink = ({ mode }: RemoteStat): boolean => (mode & 0o170000) === 0o120000;

/** The output of `stat -c '%f %s %Y'`, if it is that. */
function parseStat(output: string): RemoteStat | undefined {
    const [, mode, size, mtime] = /^([0-9a-f]+) (\d+) (-?\d+)$/i.exec(output.trim()) ?? [];
    if (mode === undefined) return undefined;
    // The protocol has 32 bits for each: a size over 4 GB is cut to the most they hold,
    // a date before 1970 to 0.
    const in32 = (value: string | undefined): number => Math.min(Math.max(Number(value), 0), 0xffffffff);
    return { mode: Number.parseInt(mode, 16), size: in32(size), mtime: in32(mtime) };
}

/** A line that `ls` wrote about a name it could not read, not adb or the shell. */
const isLsProblem = (line: string): boolean => /^(\S*\/)?ls: ./.test(line);

/** What `ls` complained about, when that is all that went wrong; nothing when adb failed. */
function lsProblems(error: unknown): string[] | undefined {
    if (!(error instanceof AdbExecError) || error.kind !== 'exit') return undefined;
    const lines = adbErrorLines(error);
    return lines.length > 0 && lines.every(isLsProblem) ? lines : undefined;
}

/** What a failed command had written until then. */
function outputOf(error: unknown): string {
    const cause = error instanceof AdbExecError ? (error.cause as { stdout?: unknown } | undefined) : undefined;
    return String(cause?.stdout ?? '');
}

function u32le(...values: number[]): Buffer {
    const buf = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => {
        buf.writeUInt32LE(value, i * 4);
    });
    return buf;
}

export class AdbUtils {
    public static async push(serial: string, localPath: string, remotePath: string): Promise<void> {
        return adbClient.push(serial, localPath, remotePath);
    }

    /**
     * What `stat` says of a path itself: of a link, not of what it leads to. Throws
     * when it cannot say, or when an old adb passes its complaint off as output.
     */
    private static async statRemote(serial: string, pathString: string): Promise<RemoteStat> {
        // The mode in hex with the file type, the size, and the date in seconds.
        const output = await adbClient.shell(serial, `stat -c '%f %s %Y' ${shArg(pathString)}`);
        const stat = parseStat(output);
        if (!stat) throw new Error(output || 'no such file or folder');
        return stat;
    }

    /**
     * What a link leads to, followed to its end; nothing for a broken link. A device
     * whose `stat` has no `-L` (Android 6) tells the kind only, through its shell.
     */
    private static async statTarget(serial: string, link: string, own: RemoteStat): Promise<RemoteStat | undefined> {
        const path = shArg(link);
        let output: string;
        try {
            output = await adbClient.shell(
                serial,
                `stat -L -c '%f %s %Y' ${path} 2>/dev/null` +
                    ` || { [ -d ${path} ] && echo '41ed 0 0'; } || { [ -f ${path} ] && echo '81a4 0 0'; } || true`,
            );
        } catch (error) {
            // Without a word it is the device's "no"; adb never fails silently.
            if (error instanceof AdbExecError && error.kind === 'exit' && !adbErrorLines(error).length)
                return undefined;
            throw error;
        }
        const target = parseStat(output);
        return target && { ...target, mtime: target.mtime || own.mtime };
    }

    /**
     * One name of a listing: what it is, and what it leads to if it is a link.
     * `problem` is the device's reason when it does not say what the name is; with
     * `gone`, because the name is no longer there. Throws when adb itself failed.
     */
    private static async statEntry(serial: string, pathString: string): Promise<ListedEntry> {
        let own: RemoteStat;
        try {
            own = await this.statRemote(serial, pathString);
        } catch (error) {
            if (error instanceof AdbExecError && error.kind !== 'exit') throw error;
            // No `stat` on the device, or none for this file: `ls` still tells the kind.
            let long: string;
            try {
                long = await adbClient.shell(serial, `ls -lad ${shArg(pathString)}`);
            } catch (lsError) {
                const lines = lsProblems(lsError);
                if (!lines) throw lsError;
                long = lines[0]!;
            }
            const type = LS_TYPES[long.charAt(0)];
            if (type === undefined || isLsProblem(long)) {
                return { own: UNKNOWN, problem: long, gone: /No such file or directory$/.test(long) };
            }
            own = { mode: type, size: 0, mtime: 0 };
        }
        return { own, target: isLink(own) ? await this.statTarget(serial, pathString, own) : undefined };
    }

    /** The names in a folder, and `ls`'s complaints about those it could not read. */
    private static async listNames(
        serial: string,
        pathString: string,
    ): Promise<{ names: string[]; problems: string[] }> {
        try {
            return { names: parseNames(await adbClient.shellRaw(serial, `ls -1a ${shArg(pathString)}`)), problems: [] };
        } catch (error) {
            // `ls` fails if one name cannot be read, though it has written the others.
            const problems = lsProblems(error);
            const names = problems ? parseNames(outputOf(error)) : [];
            if (!problems || !names.length) throw error;
            return { names, problems };
        }
    }

    public static async readdir(serial: string, pathString: string): Promise<FileStats[]> {
        // Use ls -la to list directory contents
        const output = await adbClient.shell(serial, `ls -la ${shArg(pathString)}`);
        const entries: FileStats[] = [];
        for (const line of output.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('total')) continue;
            // Parse ls -la output: permissions links owner group size date time name
            const parts = trimmed.split(/\s+/);
            if (parts.length < 7) continue;
            const permissions = parts[0]!;
            // parts.length >= 7 gate confirms parts[3] also exists
            const size = Number.parseInt(parts[3]!, 10) || 0;
            const name = parts.slice(6).join(' ');
            if (name === '.' || name === '..') continue;
            const isDir = permissions.startsWith('d') ? 1 : 0;
            // Try to get mtime
            let dateModified = 0;
            try {
                const dateStr = `${parts[4]} ${parts[5]}`;
                dateModified = new Date(dateStr).getTime();
            } catch {
                // ignore
            }
            entries.push({ name, isDir, size, dateModified });
        }
        return entries;
    }

    /**
     * Pipe stat result to a Multiplexer channel using the ADB sync protocol format.
     * Sends: STAT + 12 bytes (mode:u32le, size:u32le, mtime:u32le), of what a link
     * leads to; of the link itself only when it is broken.
     */
    public static async pipeStatToStream(serial: string, pathString: string, stream: Multiplexer): Promise<void> {
        try {
            const own = await this.statRemote(serial, pathString);
            const { mode, size, mtime } = (isLink(own) && (await this.statTarget(serial, pathString, own))) || own;
            stream.send(Buffer.concat([Buffer.from(AdbProtocol.STAT, 'ascii'), u32le(mode, size, mtime)]));
            stream.close(1000);
        } catch (error) {
            this.sendError(error, stream);
        }
    }

    /**
     * Pipe directory listing to a Multiplexer channel using the ADB sync protocol format.
     * Sends DENT entries, a PART if some of the folder could not be read, then closes
     * the channel. The DENT of a link has the link's own mode, and after its name the
     * mode, size and mtime of what it leads to, unless it is broken: a browser that
     * does not know of them stops at the name.
     */
    public static async pipeReadDirToStream(serial: string, pathString: string, stream: Multiplexer): Promise<void> {
        try {
            const { names, problems } = await this.listNames(serial, pathString);
            let sent = 0;
            for (const name of names) {
                const entryPath = pathString.endsWith('/') ? `${pathString}${name}` : `${pathString}/${name}`;
                const { own, target, problem, gone } = await this.statEntry(serial, entryPath);
                if (problem !== undefined) {
                    // An Android before 7 mixes what `ls` complains about with the names.
                    if (isLsProblem(name)) problems.push(name);
                    // One that is no UTF-8 arrives with U+FFFD in it, and is not found by that.
                    else if (!gone || name.includes('\ufffd')) problems.push(problem);
                    // Deleted since `ls` named it, or never a name.
                    if (gone || isLsProblem(name)) continue;
                }
                const nameBytes = Buffer.from(name, 'utf-8');
                stream.send(
                    Buffer.concat([
                        Buffer.from(AdbProtocol.DENT, 'ascii'),
                        u32le(own.mode, own.size, own.mtime, nameBytes.length),
                        nameBytes,
                        target ? u32le(target.mode, target.size, target.mtime) : Buffer.alloc(0),
                    ]),
                );
                sent++;
            }
            if (problems.length > 0) {
                if (sent === 0) throw new Error(problems[0]);
                const more = problems.length > 1 ? ` (+${problems.length - 1} more)` : '';
                this.sendMessage(AdbProtocol.PART, `${problems[0]}${more}`, stream);
            }
            stream.close(1000);
        } catch (error) {
            this.sendError(error, stream);
        }
    }

    /**
     * The size of a file, or of the one a link leads to. Throws when the device cannot
     * open it, with the device's reason: in what `adb exec-out` brings, that reason
     * would pass for the file. A file that the kernel makes up as it is read, under
     * /proc or /sys, has no blocks, and its size says nothing.
     */
    private static async askFile(serial: string, pathString: string): Promise<{ size: number; madeUp: boolean }> {
        const path = shArg(pathString);
        const answer = await adbClient.shell(
            serial,
            // Opened, not read: some files have no end. Android 6 has no `stat -L`.
            `{ true < ${path} && { stat -L -c '%s %b' ${path} 2>/dev/null` +
                ` || stat -c '%s %b' "$(readlink -f ${path})"; }; } 2>&1 || true`,
        );
        const [, size, blocks] = /^(\d+) (\d+)$/.exec(answer.trim()) ?? [];
        if (size === undefined) {
            const before = `${pathString}: `;
            const at = answer.indexOf(before);
            const reason = at < 0 ? answer : answer.slice(at + before.length);
            throw new Error(reason.split('\n')[0]!.trim() || 'the device did not say whether the file can be read');
        }
        return { size: Number(size), madeUp: Number(blocks) === 0 };
    }

    /**
     * The content of a file, all of it, or an error. `adb exec-out` has one stream and
     * no exit code, so the command writes `cat`'s after the content, behind a mark
     * that no file can hold.
     */
    private static async readFile(serial: string, pathString: string): Promise<Buffer> {
        const { size, madeUp } = await this.askFile(serial, pathString);
        if (size > MAX_DOWNLOAD) throw new Error(TOO_BIG);
        const mark = randomBytes(16).toString('hex');
        const adbPath = Config.getInstance().adbPath;
        const args = ['-s', serial, 'exec-out', `cat ${shArg(pathString)} 2>/dev/null; echo "${mark} $?"`];
        // This adb does not run through AdbClient, so it keeps to the rules of a stop
        // itself: none is started during one, and one that runs is known to it.
        AdbDaemonManager.assertMayRun(adbPath, args);
        const running = execFileAsync(adbPath, args, {
            maxBuffer: MAX_DOWNLOAD + 64,
            encoding: 'buffer',
            windowsHide: true,
        });
        AdbDaemonManager.trackChild(running.child);
        const output = await running.then(
            ({ stdout }) => stdout as unknown as Buffer,
            (error: NodeJS.ErrnoException) => {
                if (AdbDaemonManager.isKeptStopped()) throw new AdbExecError('stopped', adbPath, args, error);
                // It has grown since, or the kernel makes it up.
                throw error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? new Error(TOO_BIG) : error;
            },
        );
        const end = output.lastIndexOf(mark);
        const [, code] = /^ (\d+)\r*\n$/.exec(end < 0 ? '' : output.toString('latin1', end + mark.length)) ?? [];
        if (code === undefined && AdbDaemonManager.isKeptStopped()) throw new AdbExecError('stopped', adbPath, args);
        if (code === undefined) throw new Error('the connection ended before the whole file had arrived');
        if (code !== '0') throw new Error('the device could not read the whole file');
        // More is a file that is being written: what it had grown to. Less is one that
        // was cut or replaced under way, and what arrived is neither the old nor the new.
        if (end < size && !madeUp) {
            throw new Error(`only ${end} of ${size} bytes arrived: the file became smaller while it was read`);
        }
        return output.subarray(0, end);
    }

    /**
     * Pipe file contents to a Multiplexer channel using the ADB sync protocol format.
     * Sends DATA chunks then DONE, or a FAIL and nothing of the file.
     */
    public static async pipePullFileToStream(serial: string, pathString: string, stream: Multiplexer): Promise<void> {
        try {
            const data = await this.readFile(serial, pathString);
            // Send in chunks of 64KB (matches ADB sync protocol typical chunk size)
            const CHUNK_SIZE = 64 * 1024;
            for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
                const chunk = data.subarray(offset, offset + CHUNK_SIZE);
                stream.send(Buffer.concat([Buffer.from(AdbProtocol.DATA, 'ascii'), chunk]));
            }
            stream.send(Buffer.from(AdbProtocol.DONE, 'ascii'));
            stream.close();
        } catch (error) {
            this.sendError(error, stream);
        }
    }

    /** End a command with why it failed: for the user the reason, for the log its kind, as either may name a file. */
    private static sendError(error: unknown, stream: Multiplexer): void {
        Logger.for('AdbUtils').error(`a file command failed: ${describeError(error)}`);
        this.sendMessage(AdbProtocol.FAIL, adbFailureReason(error), stream);
        stream.close();
    }

    private static sendMessage(code: string, message: string, stream: Multiplexer): void {
        const text = Buffer.from(message, 'utf-8');
        stream.send(Buffer.concat([Buffer.from(code, 'ascii'), u32le(text.length), text]));
    }

    public static async getDeviceName(serial: string): Promise<string> {
        const props = await adbClient.getProperties(serial);
        return props['ro.product.model'] || 'Unknown device';
    }
}
