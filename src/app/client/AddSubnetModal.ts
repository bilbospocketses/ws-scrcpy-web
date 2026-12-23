import { parseSubnetInput } from '../../common/SubnetParser';
import { Modal } from '../ui/Modal';
import { SUBNETS_HELP_HREF, themeHelpLink } from './helpLink';

export type AddSubnetMode = 'add' | 'edit';

export interface AddSubnetModalOptions {
    onSubmit: (rawSubnet: string) => void;
    mode?: AddSubnetMode;
    initialValue?: string;
}

export class AddSubnetModal extends Modal {
    private input!: HTMLInputElement;
    private status!: HTMLDivElement;
    private addBtn!: HTMLButtonElement;
    private readonly submitCallback: (rawSubnet: string) => void;
    private readonly mode: AddSubnetMode;
    private readonly initialValue: string;

    constructor(options: AddSubnetModalOptions) {
        super({ title: options.mode === 'edit' ? 'Edit Subnet' : 'Add Subnet to Scan' });
        this.submitCallback = options.onSubmit;
        this.mode = options.mode ?? 'add';
        this.initialValue = options.initialValue ?? '';
        this.dialog.classList.add('add-subnet-modal');
    }

    protected buildBody(container: HTMLElement): void {
        // Defer so class-field init (after super) doesn't clobber assignments made here.
        queueMicrotask(() => this.fillBody(container));
    }

    private fillBody(container: HTMLElement): void {
        const help = document.createElement('p');
        help.className = 'add-subnet-help';
        help.textContent =
            'Accepted formats: CIDR (192.168.2.0/24), single IP (192.168.2.5), or range (192.168.2.10-50).';
        container.appendChild(help);

        this.input = document.createElement('input');
        this.input.type = 'text';
        this.input.className = 'add-subnet-input';
        this.input.placeholder = '192.168.2.0/24 or 192.168.2.5 or 192.168.2.10-50';
        this.input.setAttribute('aria-label', 'subnet to scan');
        this.input.setAttribute('aria-describedby', 'add-subnet-status');
        this.input.addEventListener('input', () => this.revalidate());
        this.input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && this.addBtn && !this.addBtn.disabled) this.submit();
        });
        container.appendChild(this.input);

        this.status = document.createElement('div');
        this.status.className = 'add-subnet-status';
        this.status.id = 'add-subnet-status';
        this.status.setAttribute('role', 'status');
        this.status.setAttribute('aria-live', 'polite');
        container.appendChild(this.status);

        if (this.initialValue) {
            this.input.value = this.initialValue;
            this.revalidate();
        }
    }

    protected override buildFooter(): HTMLElement | null {
        const footer = document.createElement('div');
        // Defer content so class-field init doesn't clobber this.addBtn.
        queueMicrotask(() => this.fillFooter(footer));
        return footer;
    }

    private fillFooter(footer: HTMLElement): void {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn--secondary';
        cancel.textContent = 'cancel';
        cancel.addEventListener('click', () => this.close());
        this.addBtn = document.createElement('button');
        this.addBtn.type = 'button';
        this.addBtn.className = 'btn btn--primary';
        this.addBtn.textContent = this.mode === 'edit' ? 'save' : 'add';
        this.addBtn.disabled = true;
        this.addBtn.addEventListener('click', () => this.submit());
        footer.appendChild(cancel);
        footer.appendChild(this.addBtn);
        // Edit mode starts with a valid pre-filled value — re-run validation so the save button enables.
        if (this.initialValue) this.revalidate();
    }

    private revalidate(): void {
        if (!this.input || !this.status || !this.addBtn) return;
        const raw = this.input.value.trim();
        if (!raw) {
            this.status.className = 'add-subnet-status';
            this.status.replaceChildren();
            this.input.removeAttribute('aria-invalid');
            this.addBtn.disabled = true;
            return;
        }
        const r = parseSubnetInput(raw);
        if ('reason' in r) {
            this.status.className = 'add-subnet-status error';
            this.input.setAttribute('aria-invalid', 'true');
            this.renderErrorWithCheatSheetLink(r.reason);
            this.addBtn.disabled = true;
        } else {
            const label = r.normalized.includes('/32')
                ? '✓ single host'
                : r.normalized.includes('-')
                  ? `✓ range, ${r.hostCount} host${r.hostCount === 1 ? '' : 's'}`
                  : `✓ CIDR, ${r.hostCount} host${r.hostCount === 1 ? '' : 's'}`;
            this.status.className = 'add-subnet-status ok';
            this.input.removeAttribute('aria-invalid');
            this.status.textContent = label;
            this.addBtn.disabled = false;
        }
    }

    private renderErrorWithCheatSheetLink(message: string): void {
        // The parser embeds this exact sentence for cheat-sheet references.
        // We replace it with DOM that includes a clickable link.
        const CHEAT_SHEET_NOTE = 'See the subnet cheat sheet at /help/subnets.html for help.';
        this.status.replaceChildren();

        const prefix = document.createTextNode('✗ ');
        this.status.appendChild(prefix);

        const idx = message.indexOf(CHEAT_SHEET_NOTE);
        if (idx === -1) {
            // No cheat-sheet sentence — just plain text
            this.status.appendChild(document.createTextNode(message));
            return;
        }

        const before = message.slice(0, idx);
        const after = message.slice(idx + CHEAT_SHEET_NOTE.length);
        if (before) this.status.appendChild(document.createTextNode(before));
        this.status.appendChild(document.createTextNode('See the '));
        const link = document.createElement('a');
        // The cheat sheet opens in the app's current theme (helpLink.ts).
        themeHelpLink(link, SUBNETS_HELP_HREF);
        link.target = '_blank';
        link.rel = 'noopener';
        link.className = 'add-subnet-link';
        link.textContent = 'subnet cheat sheet';
        this.status.appendChild(link);
        this.status.appendChild(document.createTextNode(' for help.'));
        if (after) this.status.appendChild(document.createTextNode(after));
    }

    private submit(): void {
        if (!this.input) return;
        const raw = this.input.value.trim();
        if (!raw) return;
        this.submitCallback(raw);
        this.close();
    }
}
