import { Modal } from '../../ui/Modal';
import { MAX_TEXT_LENGTH, typeableText, unsupportedCharacters } from '../injectText';
import type { TypeTextOptions, TypeTextResult } from '../textTyping';

export interface SendTextModalOptions {
    /** Types a text that is not empty and has a key for every character. Never called again before it has ended. */
    onSend: (text: string, options: Omit<TypeTextOptions, 'send' | 'cancel'>) => Promise<TypeTextResult>;
    onClose?: (() => void) | undefined;
    /** Whether long texts can be typed, over the connection there is now. */
    typesLongText: boolean;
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
 * It is typed with the key events for each character, so this reaches whatever
 * text field has focus on the phone, and neither clipboard is touched. A long
 * text takes a while: the dialog stays up, counts what has been sent and can
 * stop it. It says "sent" and not more: the device says when it is through with
 * the keys, but not whether a window was there to take them.
 *
 * `StreamClientScrcpy` opens and owns this dialog, and closes it with the stream.
 */
export class SendTextModal extends Modal {
    private readonly textarea: HTMLTextAreaElement;
    private readonly warning: HTMLElement;
    private readonly waiting: HTMLElement;
    /** What becomes of the text: how much has been sent, how it ended, or why it cannot be sent. */
    private readonly status: HTMLElement;
    private readonly sendButton: HTMLButtonElement;
    /** `cancel`, or `stop` while text is being typed. */
    private readonly cancelButton: HTMLButtonElement;
    private readonly onSend: SendTextModalOptions['onSend'];
    /** Keys that are down and whose release is not the device's, by `KeyboardEvent.code`. */
    private readonly heldKeys = new Set<string>();
    /** What each key went down on in this dialog, by `KeyboardEvent.code`; null for the press that sent the text. */
    private readonly pressedOn = new Map<string, EventTarget | null>();
    private isClosing = false;
    /** Ends the typing that is going on. */
    private typing?: AbortController | undefined;
    /** Whether the device takes text now. It does when the dialog opens. */
    private takesControl = true;

    constructor({ onSend, onClose, typesLongText, heldKeys = [] }: SendTextModalOptions) {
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
        this.status = this.bodyEl.querySelector('.send-text-status') as HTMLElement;
        this.sendButton = this.frameEl.querySelector('.modal-button-primary') as HTMLButtonElement;
        this.cancelButton = this.frameEl.querySelector('.send-text-cancel') as HTMLButtonElement;
        if (typesLongText) {
            this.bodyEl
                .querySelector('.send-text-hint')
                ?.append(
                    ' a long text takes a while. leave the device alone until it is sent: a tap or a key lands in the middle of it, ' +
                        'and if the window there closes, the rest is lost.',
                );
        }
        this.textarea.addEventListener('input', () => this.onInput());
        // The browser closes a dialog itself, without asking, when escape comes
        // twice with no other key or click between: once to stop, once to close.
        this.dialog.addEventListener('close', () => this.close(false));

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

        const status = document.createElement('p');
        status.className = 'send-text-status';
        status.setAttribute('role', 'status');
        status.hidden = true;
        container.appendChild(status);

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
        cancel.className = 'modal-button send-text-cancel';
        cancel.textContent = 'cancel';
        cancel.addEventListener('click', (event) => {
            // The second click of a double click on stop would close the dialog, and the rest of the text with it.
            if (event.detail <= 1) this.stopOrClose();
        });
        footer.appendChild(cancel);

        const send = document.createElement('button');
        send.type = 'button';
        send.className = 'modal-button modal-button-primary';
        send.textContent = 'send';
        send.addEventListener('click', () => this.send());
        footer.appendChild(send);

        return footer;
    }

    protected override onEscapeKey(): void {
        this.stopOrClose();
    }

    protected override onCloseButtonClick(): void {
        this.stopOrClose();
    }

    /** Too easily done by accident to lose the rest of a text over. */
    protected override onBackdropClick(): void {
        if (!this.typing) this.close();
    }

    protected override onBeforeClose(): void {
        // Also stops a click that lands while the dialog fades out from sending.
        this.isClosing = true;
        this.typing?.abort();
        swallowUntilReleased(this.heldKeys);
    }

    /** While text is being typed, stop and stay, to tell how far it got; asked again, close. */
    private stopOrClose(): void {
        if (!this.typing || this.typing.signal.aborted) this.close(false);
        else this.typing.abort();
    }

    private onKeyDown(event: KeyboardEvent): void {
        event.stopPropagation();
        if (event.code) this.heldKeys.add(event.code);
        const isEnter = event.key === 'Enter';
        // On a button, Enter presses that button, with or without a modifier.
        const onButton = event.target instanceof HTMLButtonElement;
        if (event.repeat) {
            // A key that stays down does once what it was pressed for. Escape or a
            // button would stop the typing and then close the dialog, with the
            // rest of the text; enter would go on in the box, where the focus
            // went when it sent the text. Only new lines go on, where they began.
            const isElsewhere = this.pressedOn.get(event.code) !== event.target;
            if (event.key === 'Escape' || (isEnter && (onButton || isElsewhere))) event.preventDefault();
            return;
        }
        const isSend = isEnter && (event.ctrlKey || event.metaKey) && !onButton;
        this.pressedOn.set(event.code, isSend ? null : event.target);
        if (isSend) {
            event.preventDefault();
            this.send();
        }
    }

    private onKeyUp(event: KeyboardEvent): void {
        event.stopPropagation();
        this.heldKeys.delete(event.code);
    }

    private onInput(): void {
        this.updateWarning();
        const { length } = this.textarea.value;
        this.setStatus(
            length > MAX_TEXT_LENGTH
                ? `too long: ${count(length)} characters. send at most ${count(MAX_TEXT_LENGTH)} at a time.`
                : '',
        );
        this.updateSendButton();
    }

    private setStatus(text: string): void {
        this.status.textContent = text;
        this.status.hidden = !text;
    }

    private canSend(): boolean {
        const isTooLong = this.textarea.value.length > MAX_TEXT_LENGTH;
        return this.takesControl && !this.typing && !this.isClosing && !isTooLong;
    }

    private updateSendButton(): void {
        const isDisabled = !this.canSend();
        // A disabled button drops the focus, and the next keys would go to the
        // page behind the dialog, which forwards them to the device. To the box
        // and not to the stop button: enter, still held, would press that.
        if (isDisabled && document.activeElement === this.sendButton) this.textarea.focus();
        this.sendButton.disabled = isDisabled;
        this.sendButton.title = this.takesControl ? '' : 'not connected';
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
            `the device has no key for these, so they are left out: ${named}` +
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
        this.updateSendButton();
        this.waiting.hidden = takesControl;
        this.waiting.textContent = takesControl ? '' : 'not connected. copy your text if you want to keep it.';
    }

    private send(): void {
        if (!this.canSend()) return;
        const text = typeableText(this.textarea.value);
        if (!text) {
            this.updateWarning();
            this.textarea.focus();
            return;
        }
        void this.type(text);
    }

    private async type(text: string): Promise<void> {
        const typing = new AbortController();
        this.typing = typing;
        const progress = (sent: number): string => `${count(sent)} of ${count(text.length)} characters sent`;
        const showProgress = (sent: number): void => this.setStatus(`typing… ${progress(sent)}`);
        this.textarea.readOnly = true;
        this.cancelButton.textContent = 'stop';
        this.updateSendButton();
        showProgress(0);

        const result = await this.onSend(text, { signal: typing.signal, onProgress: showProgress });

        this.typing = undefined;
        if (this.isClosing) return;
        if (result.end === 'done') {
            this.close(true);
            return;
        }
        // As long as nothing was sent, the box keeps what the user wrote, with what would be left out.
        if (result.sent > 0) this.textarea.value = text.slice(result.sent);
        this.textarea.readOnly = false;
        this.cancelButton.textContent = 'cancel';
        this.updateWarning();
        this.updateSendButton();
        this.setStatus(
            result.end === 'refused'
                ? `not sent: ${result.reason}`
                : `${howItEnded(result)}. ${progress(result.sent)}.${aboutTheRest(result, text)}`,
        );
    }
}

const count = (characters: number): string => characters.toLocaleString('en-US');

function howItEnded(result: TypeTextResult): string {
    if (result.end === 'failed') return `stopped: ${result.reason}`;
    if (result.end === 'slow') {
        return (
            `stopped: this field is very slow, so some of the last ${count(result.unsure)} characters ` +
            'may be missing'
        );
    }
    return 'stopped';
}

function aboutTheRest(result: TypeTextResult, text: string): string {
    if (result.sent === text.length) return '';
    const isUnsure = (result.end === 'failed' || result.end === 'stopped') && result.unsure > 0;
    if (!isUnsure) return ' the rest is in the box.';
    return ` the rest is in the box, but its first ${count(result.unsure)} may be on the device already.`;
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
