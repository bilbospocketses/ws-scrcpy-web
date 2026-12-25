/** Modes of the kinds of entry the file browser tells apart. */
export const FILE = 0o100644;
export const DIR = 0o040755;
export const LINK = 0o120777;

/** What a folder holds: each entry's name and mode. */
export type Folder = [name: string, mode: number][];

const u32 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const text = (s: string): number[] => [...new TextEncoder().encode(s)];

/** One command the file browser sent, with the channel its answer goes to. */
export class DeviceCommand {
    /** The browser's end of the channel. Closing it, from either end, is told once. */
    readonly channel = Object.assign(new EventTarget(), {
        readyState: 1,
        OPEN: 1,
        CONNECTING: 0,
        close: () => this.close(),
    });

    constructor(
        readonly cmd: string,
        readonly path: string,
    ) {}

    stat(mode: number): void {
        this.reply('STAT', [...u32(mode), ...u32(0), ...u32(0)]);
    }

    entry(name: string, mode: number): void {
        this.reply('DENT', [...u32(mode), ...u32(1), ...u32(1), ...u32(text(name).length), ...text(name)]);
    }

    /** A link, with what it leads to as the server sends it: after the name. A broken one is a plain `entry`. */
    link(name: string, target: number, size = 1): void {
        const own = [...u32(LINK), ...u32(1), ...u32(1), ...u32(text(name).length), ...text(name)];
        this.reply('DENT', [...own, ...u32(target), ...u32(size), ...u32(1)]);
    }

    /** Some of the folder could not be read. */
    part(message: string): void {
        this.reply('PART', [...u32(text(message).length), ...text(message)]);
    }

    data(content: string): void {
        this.reply('DATA', text(content));
    }

    done(): void {
        this.reply('DONE', []);
    }

    /** As the server fails a command: the reason, then an ordinary close. */
    fail(message: string): void {
        this.reply('FAIL', [...u32(text(message).length), ...text(message)]);
        this.close();
    }

    close(code = 1000, reason = ''): void {
        if (this.channel.readyState !== 1) return;
        this.channel.readyState = 3;
        this.channel.dispatchEvent(new CloseEvent('close', { code, reason }));
    }

    private reply(code: string, body: number[]): void {
        this.channel.dispatchEvent(
            new MessageEvent('message', { data: new Uint8Array([...text(code), ...body]).buffer }),
        );
    }
}

/**
 * The device's side of the file browser's FSLS channel: a tree of folders,
 * answered as the server answers it, and only when told to, so a load can be
 * caught half way. For jsdom tests.
 */
export class FakeFileDevice extends EventTarget {
    readonly OPEN = 1;
    readonly CONNECTING = 0;
    readyState = 1;
    /** Commands not answered yet, oldest first. */
    private readonly waiting: DeviceCommand[] = [];

    constructor(readonly folders: Record<string, Folder>) {
        super();
    }

    close(): void {}

    createChannel(payload: Uint8Array): EventTarget {
        const command = new DeviceCommand(
            new TextDecoder().decode(payload.subarray(0, 4)),
            new TextDecoder().decode(payload.subarray(8)),
        );
        this.waiting.push(command);
        return command.channel;
    }

    /** What is waiting for an answer, as `STAT /path`. */
    asked(): string[] {
        return this.waiting.map((w) => `${w.cmd} ${w.path}`);
    }

    /** The oldest waiting command of this kind for this path, to answer by hand. */
    take(cmd: string, path: string): DeviceCommand {
        const command = this.waiting.find((w) => w.cmd === cmd && w.path === path);
        if (!command) throw new Error(`"${cmd} ${path}" was not asked for; waiting: ${this.asked().join(', ')}`);
        this.waiting.splice(this.waiting.indexOf(command), 1);
        return command;
    }

    /** Answer everything asked for, and what that leads to. */
    answer(): void {
        while (this.waiting.length > 0) this.answerOne();
    }

    /** Answer the oldest command only. */
    answerOne(): void {
        const next = this.waiting.shift();
        if (!next) return;
        if (next.cmd === 'STAT') {
            next.stat(DIR);
        } else {
            for (const [name, mode] of this.folders[next.path] ?? []) next.entry(name, mode);
        }
        next.close();
    }

    /** Send the listing of this folder: its STAT if that is still to come, then its entries. */
    list(path: string): void {
        if (this.asked().includes(`STAT ${path}`)) {
            const stat = this.take('STAT', path);
            stat.stat(DIR);
            stat.close();
        }
        const list = this.take('LIST', path);
        for (const [name, mode] of this.folders[path] ?? []) list.entry(name, mode);
        list.close();
    }

    /** Two listings at once: every waiting one sends an entry in turn, then all close. */
    answerInterleaved(): void {
        // A STAT first, so the listing it leads to is waiting beside the older one.
        for (const s of this.waiting.filter((w) => w.cmd === 'STAT')) {
            this.waiting.splice(this.waiting.indexOf(s), 1);
            s.stat(DIR);
            s.close();
        }
        const lists = this.waiting.splice(0);
        const most = Math.max(...lists.map((l) => (this.folders[l.path] ?? []).length));
        for (let i = 0; i < most; i++) {
            for (const l of lists) {
                const entry = this.folders[l.path]?.[i];
                if (entry) l.entry(...entry);
            }
        }
        for (const l of lists) l.close();
    }
}
