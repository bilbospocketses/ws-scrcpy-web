import { Modal } from '../../ui/Modal';
import { unsupportedCharacters } from '../injectText';

export interface SendTextModalOptions {
    /** Called at most once, with non-empty text. */
    onSend: (text: string) => void;
    onClose?: (() => void) | undefined;
    /**
     * Keys already down when the dialog opens, by `KeyboardEvent.code`. The
     * device has been told they are up, so their real release must not reach it.
     */
    heldKeys?: readonly string[];
}

/** How many characters the warning names before it only counts the rest. */
const MAX_NAMED_CHARACTERS = 20;

/**
 * Paste/type text, then send it to the device as key presses.
 *
 * scrcpy's `TYPE_INJECT_TEXT` walks the string and injects the key events for
 * each character, so this reaches whatever text field has focus on the phone
 * without going through the host clipboard.
 *
 * `StreamClientScrcpy` opens and owns this dialog, and closes it with the stream.
 */
export class SendTextModal extends Modal {
    private readonly textarea: HTMLTextAreaElement;
    private readonly warning: HTMLElement;
    private readonly waiting: HTMLElement;
    private readonly sendButton: HTMLButtonElement;
    private readonly onSend: (text: string) => void;
    /** Keys that are down and whose release is not the device's, by `KeyboardEvent.code`. */
    private readonly heldKeys = new Set<string>();
    private sent = false;
    /** Whether the device takes text now. It does when the dialog opens. */
    private takesControl = true;

    constructor({ onSend, onClose, heldKeys = [] }: SendTextModalOptions) {
        super({
            title: 'send text as key presses',
            onClose: () => onClose?.(),
            // The theme button saves the server-wide theme, which is not the
            // embedding page's to change.
            themeToggle: !document.body.hasAttribute('data-embed-entry'),
            dialogClass: 'stream-dialog',
        });
        this.onSend = onSend;
        for (const code of heldKeys) this.heldKeys.add(code);
        this.dialog.classList.add('send-text-modal');
        this.textarea = this.bodyEl.querySelector('textarea') as HTMLTextAreaElement;
        this.warning = this.bodyEl.querySelector('.send-text-warning') as HTMLElement;
        this.waiting = this.bodyEl.querySelector('.send-text-waiting') as HTMLElement;
        this.sendButton = this.frameEl.querySelector('.modal-button-primary') as HTMLButtonElement;
        this.textarea.addEventListener('input', () => this.updateWarning());

        // The stream's keyboard capture and UHID handlers listen on body and
        // document in the bubble phase, so stopping keys at the dialog keeps all
        // of them off the phone, whichever part of the dialog has focus. The
        // tabindex makes a click on the hint focus the dialog, not the page.
        this.dialog.tabIndex = -1;
        this.dialog.addEventListener('keydown', (event) => this.onKeyDown(event));
        this.dialog.addEventListener('keyup', (event) => this.onKeyUp(event));
        queueMicrotask(() => this.textarea.focus());
    }

    protected buildBody(container: HTMLElement): void {
        const hint = document.createElement('p');
        hint.className = 'send-text-hint';
        hint.textContent =
            'paste or type text. each character is sent to the device as a key press; new lines and tabs are sent as enter and tab.';
        container.appendChild(hint);

        const textarea = document.createElement('textarea');
        textarea.className = 'send-text-input';
        textarea.placeholder = 'paste text here…';
        textarea.spellcheck = false;
        container.appendChild(textarea);

        const warning = document.createElement('p');
        warning.className = 'send-text-warning';
        warning.setAttribute('role', 'status');
        warning.hidden = true;
        container.appendChild(warning);

        const waiting = document.createElement('p');
        waiting.className = 'send-text-waiting';
        waiting.setAttribute('role', 'status');
        waiting.hidden = true;
        container.appendChild(waiting);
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

    protected override onBeforeClose(): void {
        // Also stops a click that lands while the dialog fades out from sending.
        this.sent = true;
        swallowUntilReleased(this.heldKeys);
    }

    private onKeyDown(event: KeyboardEvent): void {
        event.stopPropagation();
        if (event.code) this.heldKeys.add(event.code);
        // On a button, Enter presses that button, with or without a modifier.
        const onButton = event.target instanceof HTMLButtonElement;
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !onButton) {
            event.preventDefault();
            this.send();
        }
    }

    private onKeyUp(event: KeyboardEvent): void {
        event.stopPropagation();
        this.heldKeys.delete(event.code);
    }

    private updateWarning(): void {
        const characters = unsupportedCharacters(this.textarea.value);
        this.warning.hidden = characters.length === 0;
        if (characters.length === 0) {
            this.warning.textContent = '';
            return;
        }
        const named = characters.slice(0, MAX_NAMED_CHARACTERS).map(nameCharacter).join(' ');
        const more = characters.length - MAX_NAMED_CHARACTERS;
        this.warning.textContent =
            `the device has no key for these, so they will probably not arrive: ${named}` +
            `${more > 0 ? ` and ${more} more` : ''}. to keep them, copy the text, use the toolbar's ` +
            '"push host clipboard to device" button and paste on the device.';
    }

    /**
     * Hold back sending while the device takes no text, after a refresh or a
     * lost connection, and allow it again if the stream comes back. The user
     * cannot bring it back from here, since the toolbar's refresh button is out
     * of reach behind the dialog, so the message promises nothing.
     */
    public setTakesControl(takesControl: boolean): void {
        this.takesControl = takesControl;
        // A disabled button drops the focus, and the next keys would go to the
        // page behind the dialog, which forwards them to the device.
        if (!takesControl && document.activeElement === this.sendButton) this.textarea.focus();
        this.sendButton.disabled = !takesControl;
        this.sendButton.title = takesControl ? '' : 'not connected';
        this.waiting.hidden = takesControl;
        this.waiting.textContent = takesControl ? '' : 'not connected. copy your text if you want to keep it.';
    }

    private send(): void {
        if (this.sent || !this.takesControl) return;
        const text = this.textarea.value;
        if (!text) {
            this.textarea.focus();
            return;
        }
        this.sent = true;
        this.onSend(text);
        this.close(true);
    }
}

/** The character itself, or its code point when there would be nothing to see. */
function nameCharacter(character: string): string {
    if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(character)) return character;
    const codePoint = character.codePointAt(0) ?? 0;
    return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

/**
 * Keep the rest of these key presses off the phone. Enter and Escape close the
 * dialog on the way down, so their release, and any repeat while they are held,
 * goes to whatever gets focus next: the toolbar button that opened the dialog,
 * whose keys the stream forwards.
 */
function swallowUntilReleased(held: ReadonlySet<string>): void {
    const pending = new Set(held);
    if (pending.size === 0) return;

    const onKey = (event: KeyboardEvent): void => {
        if (!pending.has(event.code)) return;
        const isNewPress = event.type === 'keydown' && !event.repeat;
        // A new press means the release never came (macOS sends none for a key
        // let go while cmd is down), so it belongs to the page.
        if (isNewPress || event.type === 'keyup') pending.delete(event.code);
        if (!isNewPress) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
        if (pending.size === 0) stop();
    };
    // Another window gets the releases from here on.
    const stop = (): void => {
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('keyup', onKey, true);
        window.removeEventListener('blur', stop);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', stop);
}
