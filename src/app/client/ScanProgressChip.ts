export type ChipState = 'scanning' | 'draining' | 'complete' | 'cancelled';

export interface ScanProgressChipOptions {
    parent: HTMLElement; // mounts inside this element
    onCancel: () => void;
    onDismiss?: () => void; // fires once when the chip is removed (manual × or auto-hide)
}

const MIN_DRAIN_DISPLAY_MS = 1200;

export class ScanProgressChip {
    private readonly el: HTMLDivElement;
    private readonly label: HTMLSpanElement;
    private readonly cancelBtn: HTMLButtonElement;
    private readonly dismissBtn: HTMLButtonElement;
    private autoHideTimer?: number;
    private drainStartedAt?: number;
    private cancelTimer?: number;
    private dismissed = false;
    private state: ChipState = 'scanning';

    constructor(private readonly opts: ScanProgressChipOptions) {
        this.el = document.createElement('div');
        this.el.className = 'scan-progress-chip';

        this.label = document.createElement('span');
        this.label.className = 'scan-progress-label';
        this.label.setAttribute('role', 'status');
        this.label.setAttribute('aria-live', 'polite');
        this.label.setAttribute('aria-atomic', 'true');
        this.el.appendChild(this.label);

        this.cancelBtn = document.createElement('button');
        this.cancelBtn.type = 'button';
        this.cancelBtn.className = 'scan-progress-cancel';
        this.cancelBtn.textContent = 'cancel';
        this.cancelBtn.addEventListener('click', () => this.opts.onCancel());
        this.el.appendChild(this.cancelBtn);

        this.dismissBtn = document.createElement('button');
        this.dismissBtn.type = 'button';
        this.dismissBtn.className = 'scan-progress-dismiss';
        this.dismissBtn.textContent = '×';
        this.dismissBtn.setAttribute('aria-label', 'dismiss');
        this.dismissBtn.addEventListener('click', () => this.dismiss());
        this.dismissBtn.hidden = true;
        this.el.appendChild(this.dismissBtn);

        this.opts.parent.insertBefore(this.el, this.opts.parent.firstChild);
        this.setScanning(0, 0, 0);
    }

    setScanning(checked: number, total: number, foundSoFar: number): void {
        // Once drain has begun (or the chip is terminal), ignore stale progress updates
        // so they don't overwrite "Finishing active scans…" or "Scan canceled/complete".
        if (this.state !== 'scanning') return;
        this.setState('scanning');
        const counter = total > 0 ? ` · ${checked} / ${total}` : '';
        const found = foundSoFar > 0 ? ` · ${foundSoFar} found` : '';
        this.label.textContent = `Scanning network${counter}${found}`;
    }

    setDraining(): void {
        this.setState('draining');
        this.label.textContent = 'Finishing active scans…';
        this.drainStartedAt = Date.now();
    }

    setComplete(found: number): void {
        this.setState('complete');
        this.label.textContent = `Scan complete · ${found} device${found === 1 ? '' : 's'} found`;
        this.scheduleAutoHide(5000);
    }

    setCancelled(found: number): void {
        const elapsed = this.drainStartedAt != null ? Date.now() - this.drainStartedAt : Infinity;
        const remaining = Math.max(0, MIN_DRAIN_DISPLAY_MS - elapsed);
        if (remaining === 0) {
            this.applyCancelled(found);
            return;
        }
        if (this.cancelTimer) clearTimeout(this.cancelTimer);
        this.cancelTimer = setTimeout(() => this.applyCancelled(found), remaining) as unknown as number;
    }

    private applyCancelled(found: number): void {
        this.setState('cancelled');
        this.label.textContent = `Scan canceled · ${found} device${found === 1 ? '' : 's'} found`;
        this.scheduleAutoHide(10000);
    }

    dismiss(): void {
        if (this.dismissed) return;
        this.dismissed = true;
        if (this.autoHideTimer) clearTimeout(this.autoHideTimer);
        if (this.cancelTimer) clearTimeout(this.cancelTimer);
        this.el.remove();
        this.opts.onDismiss?.();
    }

    private setState(state: ChipState): void {
        this.state = state;
        this.cancelBtn.hidden = state !== 'scanning';
        this.dismissBtn.hidden = state !== 'complete' && state !== 'cancelled';
    }

    private scheduleAutoHide(ms: number): void {
        if (this.autoHideTimer) clearTimeout(this.autoHideTimer);
        this.autoHideTimer = setTimeout(() => this.dismiss(), ms) as unknown as number;
    }
}
