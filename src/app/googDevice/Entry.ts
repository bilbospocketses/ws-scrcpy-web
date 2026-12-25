import { Stats } from './Stats';

export class Entry extends Stats {
    constructor(
        public name: string,
        mode: number,
        size: number,
        mtime: number,
        /** A link, of which mode, size and date are those of what it leads to. */
        private readonly followed = false,
    ) {
        super(mode, size, mtime);
    }

    /** Also for a link that is a folder or a file as well, because it leads to one. */
    public override isSymbolicLink(): boolean {
        return this.followed || super.isSymbolicLink();
    }

    public override toString(): string {
        return this.name;
    }
}
