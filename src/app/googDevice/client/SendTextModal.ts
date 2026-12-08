import { Modal } from '../../ui/Modal';

/**
 * Paste/type text, then send it to the device as key presses.
 *
 * scrcpy's `TYPE_INJECT_TEXT` walks the string and injects the key events for
 * each character, so this reaches whatever text field has focus on the phone
 * without going through the host clipboard.
 */
export class SendTextModal extends Modal {
    private textarea!: HTMLTextAreaElement;
    private readonly onSend: (text: string) => void;

    constructor(onSend: (text: string) => void) {
        super({ title: 'Send text as key presses' });
        this.onSend = onSend;
        this.dialog.classList.add('send-text-modal');
        this.textarea = this.bodyEl.querySelector('textarea') as HTMLTextAreaElement;
        queueMicrotask(() => this.textarea.focus());
    }

    protected buildBody(container: HTMLElement): void {
        const hint = document.createElement('p');
        hint.className = 'send-text-hint';
        hint.textContent =
            'Paste or type text. Each character is sent to the device as a key press; some symbols and emoji may not be supported.';
        container.appendChild(hint);

        const textarea = document.createElement('textarea');
        textarea.className = 'send-text-input';
        textarea.placeholder = 'Paste text here…';
        textarea.spellcheck = false;
        // Keep the stream's keyboard capture and UHID handlers from eating the
        // keys we type here. They listen on body/document in the bubble phase.
        textarea.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                this.send();
            }
        });
        textarea.addEventListener('keyup', (event) => event.stopPropagation());
        container.appendChild(textarea);
    }

    protected override buildFooter(): HTMLElement | null {
        const footer = document.createElement('div');
        footer.style.cssText = 'display: flex; gap: 8px; justify-content: flex-end;';

        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'modal-button';
        cancel.textContent = 'cancel';
        cancel.addEventListener('click', () => this.close(false));
        footer.appendChild(cancel);

        const send = document.createElement('button');
        send.type = 'button';
        send.className = 'modal-button modal-button-primary';
        send.textContent = 'send';
        send.addEventListener('click', () => this.send());
        footer.appendChild(send);

        return footer;
    }

    private send(): void {
        const text = this.textarea.value;
        if (!text) {
            this.textarea.focus();
            return;
        }
        this.onSend(text);
        this.close(true);
    }
}
