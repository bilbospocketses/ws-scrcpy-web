import { Modal } from '../ui/Modal';

export interface LargeSubnetWarningOptions {
    totalHosts: number;
    subnetBreakdown: { normalized: string; hostCount: number; annotation: string }[];
    onContinue: () => void;
}

export class LargeSubnetWarningModal extends Modal {
    private readonly data: LargeSubnetWarningOptions;

    constructor(options: LargeSubnetWarningOptions) {
        super({ title: 'Large Scan — Confirm' });
        this.data = options;
        this.dialog.classList.add('large-subnet-warning-modal');
    }

    protected buildBody(container: HTMLElement): void {
        // The Modal base's buildBody is called DURING super() — at that point
        // this.data is not yet set. We fill in content via a one-shot microtask
        // that runs after the constructor returns and this.data is populated.
        queueMicrotask(() => this.fillBody(container));
    }

    private fillBody(container: HTMLElement): void {
        const summary = document.createElement('p');
        summary.innerHTML =
            `The scan covers <strong>${this.data.totalHosts.toLocaleString()} hosts</strong> ` +
            `across <strong>${this.data.subnetBreakdown.length} subnet${this.data.subnetBreakdown.length === 1 ? '' : 's'}</strong>. ` +
            `At roughly 30 seconds per 1,000 hosts, this will take about <strong>${formatDuration(this.data.totalHosts)}</strong>.`;
        container.appendChild(summary);

        const list = document.createElement('ul');
        list.className = 'large-subnet-list';
        for (const row of this.data.subnetBreakdown) {
            const li = document.createElement('li');
            li.textContent = `${row.normalized} — ${row.hostCount.toLocaleString()} host${row.hostCount === 1 ? '' : 's'} (${row.annotation})`;
            list.appendChild(li);
        }
        container.appendChild(list);

        const advice = document.createElement('p');
        advice.className = 'large-subnet-advice';
        advice.textContent = 'To narrow the scan, cancel and edit subnets. Otherwise continue.';
        container.appendChild(advice);
    }

    protected override buildFooter(): HTMLElement | null {
        const footer = document.createElement('div');
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn--secondary';
        cancel.textContent = 'cancel';
        cancel.addEventListener('click', () => this.close());
        const cont = document.createElement('button');
        cont.type = 'button';
        cont.className = 'btn btn--primary';
        cont.textContent = 'continue scan';
        cont.addEventListener('click', () => {
            // Close first: onContinue closes the parent, which closes its open
            // children, so closing after it would close this dialog twice.
            this.close();
            this.data.onContinue();
        });
        footer.appendChild(cancel);
        footer.appendChild(cont);
        return footer;
    }
}

function formatDuration(totalHosts: number): string {
    const seconds = Math.round((totalHosts / 1000) * 30);
    if (seconds < 60) return `${seconds} seconds`;
    const minutes = Math.round(seconds / 60);
    return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}
