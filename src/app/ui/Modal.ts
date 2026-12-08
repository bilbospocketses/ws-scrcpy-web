import '../../style/modal.css';
import { createThemeToggle } from '../client/ThemeToggle';

/** Gap kept between a moved/resized frame and the viewport edge. */
const VIEWPORT_MARGIN = 8;
/** A resized window may not be shrunk below this, however small its CSS default. */
const MIN_MODAL_WIDTH = 260;
const MIN_MODAL_HEIGHT = 140;

export interface ModalOptions {
    title: string;
    onClose?: ((result: unknown) => void) | undefined;
    /**
     * When false, the modal is a forced choice: no close (×) button is
     * rendered, and Escape / backdrop clicks are ignored — the only way to
     * dismiss it is an explicit in-body action. Defaults to true.
     */
    dismissible?: boolean;
    /**
     * Render this window inside another dialog's frame (a docked pane beside
     * the stream) instead of as a second top-level modal. A second
     * `showModal()` would make the stream below it inert — clicks would never
     * reach the video — so a hosted window is shown non-modally: it paints in
     * the host dialog's top layer, and both windows stay interactive.
     */
    host?: HTMLElement | undefined;
}

export abstract class Modal {
    /** The parent whose `openChild` is running; every modal built meanwhile becomes its child. */
    private static openingParent: Modal | null = null;
    /** Gives every dialog a unique `aria-labelledby` target. */
    private static titleCounter = 0;
    /** Child dialogs opened through `openChild` that are still up; closed when this one closes. */
    private readonly openChildren = new Set<Modal>();
    // A field initialiser rather than a constructor line, so a child registers
    // before anything in its constructor runs.
    private parentModal: Modal | null = Modal.openingParent?.adopt(this) ?? null;
    /** Set when close() begins; a child's answer arriving after it is no answer. */
    private closeStarted = false;
    protected readonly dialog: HTMLDialogElement;
    protected readonly frameEl: HTMLElement;
    protected readonly bodyEl: HTMLElement;
    private readonly headerControls: HTMLElement;
    private readonly closeBtn?: HTMLButtonElement;
    private readonly dismissible: boolean;
    private readonly options: ModalOptions;
    // A modal closes once. Set by close(); every later close() is a no-op.
    private closed = false;
    // The pending close scheduled by closeAfter(), cleared by close().
    private closeTimer?: ReturnType<typeof setTimeout> | undefined;

    constructor(options: ModalOptions) {
        this.options = options;
        this.dismissible = options.dismissible !== false;

        // Create <dialog>
        this.dialog = document.createElement('dialog');
        this.dialog.classList.add('modal');

        // Create .modal-frame (the visible glassmorphism box)
        this.frameEl = document.createElement('div');
        this.frameEl.classList.add('modal-frame');

        // Header
        const header = document.createElement('div');
        header.classList.add('modal-header');

        const title = document.createElement('span');
        title.classList.add('modal-title');
        title.id = `modal-title-${++Modal.titleCounter}`;
        title.textContent = options.title;
        header.appendChild(title);

        // Header right-side controls: theme toggle + (optional subclass buttons) + close button
        this.headerControls = document.createElement('div');
        this.headerControls.classList.add('modal-header-controls');

        const themeBtn = createThemeToggle();
        themeBtn.classList.add('modal-close'); // reuse close button sizing
        this.headerControls.appendChild(themeBtn);

        // Forced-choice modals (dismissible: false) render no \u00d7 \u2014 the user
        // must pick an in-body action.
        if (this.dismissible) {
            this.closeBtn = document.createElement('button');
            this.closeBtn.type = 'button';
            this.closeBtn.classList.add('modal-close');
            this.closeBtn.textContent = '\u00d7';
            this.closeBtn.setAttribute('aria-label', 'Close');
            this.closeBtn.addEventListener('click', () => this.onCloseButtonClick());
            this.headerControls.appendChild(this.closeBtn);
        }

        header.appendChild(this.headerControls);
        // A docked pane is placed by the host's layout, not dragged around it.
        if (!options.host) {
            this.enableHeaderDrag(header, this.frameEl);
        }

        // Body
        this.bodyEl = document.createElement('div');
        this.bodyEl.classList.add('modal-body');
        this.buildBody(this.bodyEl);

        // Assemble frame
        this.frameEl.appendChild(header);
        this.frameEl.appendChild(this.bodyEl);

        // Optional footer
        const footer = this.buildFooter();
        if (footer) {
            footer.classList.add('modal-footer');
            this.frameEl.appendChild(footer);
        }

        // The workspace windows (shell, files) also resize from their
        // bottom-right corner, so two of them can share the screen. A hosted
        // pane gets its size from the host, so it has no grip.
        if (this.isResizable() && !options.host) {
            this.enableResize(this.frameEl);
        }

        this.dialog.appendChild(this.frameEl);
        this.dialog.setAttribute('aria-labelledby', title.id);

        // Event listeners
        this.dialog.addEventListener('cancel', (e) => {
            e.preventDefault();
            // A hosted pane (a terminal) owns Escape while it is open: the
            // browser still fires `cancel` on this modal for it, and closing
            // the stream under a shell would be a surprise.
            if (this.dialog.querySelector('dialog.modal-hosted[open]')) {
                return;
            }
            if (this.dismissible) {
                this.onEscapeKey(e);
            }
        });

        this.dialog.addEventListener('click', (e) => {
            if (this.dismissible && e.target === this.dialog) {
                this.onBackdropClick(e as MouseEvent);
            }
        });

        // Keys typed into a dialog belong to it. Page-level handlers (the
        // stream's keyboard/UHID capture, which calls preventDefault and sends
        // the key to the mirrored device) must not see them: with a shell or
        // file window open over a stream, they were swallowing spaces and
        // shifted letters before the terminal ever got them. The stream viewer
        // itself opts out — forwarding its keys *is* its job.
        if (this.ownsKeyboard()) {
            for (const type of ['keydown', 'keyup'] as const) {
                this.dialog.addEventListener(type, (event) => event.stopPropagation());
            }
        }

        // Show
        if (options.host) {
            this.dialog.classList.add('modal-hosted');
            options.host.appendChild(this.dialog);
            this.dialog.show();
        } else {
            document.body.appendChild(this.dialog);
            this.dialog.showModal();
        }
    }

    /**
     * Move the window by dragging its header. The dialog itself stays modal:
     * this only repositions the frame, so focus trapping, Escape/backdrop
     * handling and every existing modal behaviour are unchanged.
     */
    private enableHeaderDrag(header: HTMLElement, frame: HTMLElement): void {
        let pointerId: number | null = null;
        let startX = 0;
        let startY = 0;
        let startLeft = 0;
        let startTop = 0;

        const isControl = (target: EventTarget | null): boolean =>
            target instanceof Element && !!target.closest('button, a, input, select, textarea, label, [role="button"]');

        const onPointerDown = (event: PointerEvent): void => {
            if (event.button !== 0 || isControl(event.target)) return;
            pointerId = event.pointerId;
            startX = event.clientX;
            startY = event.clientY;
            startLeft = Number.parseFloat(frame.style.left) || 0;
            startTop = Number.parseFloat(frame.style.top) || 0;
            header.setPointerCapture?.(event.pointerId);
            header.classList.add('dragging');
            event.preventDefault();
        };

        const onPointerMove = (event: PointerEvent): void => {
            if (pointerId !== event.pointerId) return;

            let left = startLeft + event.clientX - startX;
            let top = startTop + event.clientY - startY;
            frame.style.left = `${left}px`;
            frame.style.top = `${top}px`;

            const rect = frame.getBoundingClientRect();
            if (rect.left < VIEWPORT_MARGIN) {
                left += VIEWPORT_MARGIN - rect.left;
                frame.style.left = `${left}px`;
            }
            if (rect.right > window.innerWidth - VIEWPORT_MARGIN) {
                left -= rect.right - (window.innerWidth - VIEWPORT_MARGIN);
                frame.style.left = `${left}px`;
            }
            if (rect.top < VIEWPORT_MARGIN) {
                top += VIEWPORT_MARGIN - rect.top;
                frame.style.top = `${top}px`;
            }
            // Keep the bottom reachable when the frame is shorter than the
            // viewport; a taller frame may legitimately extend past it.
            if (
                rect.height < window.innerHeight - VIEWPORT_MARGIN * 2 &&
                rect.bottom > window.innerHeight - VIEWPORT_MARGIN
            ) {
                top -= rect.bottom - (window.innerHeight - VIEWPORT_MARGIN);
                frame.style.top = `${top}px`;
            }
        };

        const onPointerUp = (event: PointerEvent): void => {
            if (pointerId !== event.pointerId) return;
            pointerId = null;
            header.classList.remove('dragging');
            if (header.hasPointerCapture?.(event.pointerId)) {
                header.releasePointerCapture(event.pointerId);
            }
        };

        header.addEventListener('pointerdown', onPointerDown);
        header.addEventListener('pointermove', onPointerMove);
        header.addEventListener('pointerup', onPointerUp);
        header.addEventListener('pointercancel', onPointerUp);
        header.addEventListener('dragstart', (event) => event.preventDefault());
    }

    /**
     * Opt in to the bottom-right resize grip. Off by default: content-sized
     * dialogs (settings, confirmations) have no reason to be resized, while the
     * shell/file windows are workspace windows the user arranges.
     */
    protected isResizable(): boolean {
        return false;
    }

    /**
     * Whether keys pressed inside this dialog are consumed here. True for
     * ordinary dialogs; the stream viewer overrides it because its whole point
     * is forwarding keyboard input to the device.
     */
    protected ownsKeyboard(): boolean {
        return true;
    }

    /**
     * Resize the window from its bottom-right corner.
     *
     * The frame is a centred, content-sized block, so growing it re-centres the
     * dialog around the new size: each step puts the top-left corner back where
     * the drag started, which is what makes the grip feel attached to the
     * pointer. The CSS max-* limits are lifted for the duration, because a
     * workspace window may legitimately grow past its designed size, and the
     * size is clamped to the viewport by hand instead.
     */
    private enableResize(frame: HTMLElement): void {
        const handle = document.createElement('div');
        handle.className = 'modal-resize-handle';
        handle.setAttribute('aria-hidden', 'true');
        frame.classList.add('resizable');
        frame.appendChild(handle);

        let pointerId: number | null = null;
        let startX = 0;
        let startY = 0;
        let startWidth = 0;
        let startHeight = 0;
        let anchorLeft = 0;
        let anchorTop = 0;

        const onPointerDown = (event: PointerEvent): void => {
            if (event.button !== 0) return;
            pointerId = event.pointerId;
            startX = event.clientX;
            startY = event.clientY;
            // offsetWidth/Height are layout sizes: unaffected by the entry
            // animation's transform, unlike getBoundingClientRect.
            startWidth = frame.offsetWidth;
            startHeight = frame.offsetHeight;
            const rect = frame.getBoundingClientRect();
            anchorLeft = rect.left;
            anchorTop = rect.top;
            // border-box makes the inline width equal the size the user sees,
            // so the corner tracks the pointer exactly.
            frame.style.boxSizing = 'border-box';
            frame.style.width = `${startWidth}px`;
            frame.style.height = `${startHeight}px`;
            frame.style.maxWidth = 'none';
            frame.style.maxHeight = 'none';
            handle.setPointerCapture?.(event.pointerId);
            frame.classList.add('resizing');
            event.preventDefault();
        };

        const onPointerMove = (event: PointerEvent): void => {
            if (pointerId !== event.pointerId) return;

            const style = getComputedStyle(frame);
            const maxWidth = Math.max(window.innerWidth - VIEWPORT_MARGIN - anchorLeft, MIN_MODAL_WIDTH);
            const maxHeight = Math.max(window.innerHeight - VIEWPORT_MARGIN - anchorTop, MIN_MODAL_HEIGHT);
            const minWidth = Math.min(Number.parseFloat(style.minWidth) || MIN_MODAL_WIDTH, maxWidth);
            const minHeight = Math.min(Number.parseFloat(style.minHeight) || MIN_MODAL_HEIGHT, maxHeight);
            const width = Math.min(Math.max(startWidth + event.clientX - startX, minWidth), maxWidth);
            const height = Math.min(Math.max(startHeight + event.clientY - startY, minHeight), maxHeight);
            frame.style.width = `${width}px`;
            frame.style.height = `${height}px`;

            // Undo the re-centring a size change causes, so the anchored corner
            // does not drift (a fraction of a pixel is not worth a relayout).
            const rect = frame.getBoundingClientRect();
            if (Math.abs(anchorLeft - rect.left) > 0.5) {
                frame.style.left = `${(Number.parseFloat(frame.style.left) || 0) + anchorLeft - rect.left}px`;
            }
            if (Math.abs(anchorTop - rect.top) > 0.5) {
                frame.style.top = `${(Number.parseFloat(frame.style.top) || 0) + anchorTop - rect.top}px`;
            }
        };

        const onPointerUp = (event: PointerEvent): void => {
            if (pointerId !== event.pointerId) return;
            pointerId = null;
            frame.classList.remove('resizing');
            if (handle.hasPointerCapture?.(event.pointerId)) {
                handle.releasePointerCapture(event.pointerId);
            }
        };

        // Double-clicking the grip restores the CSS default size and position.
        handle.addEventListener('dblclick', () => {
            for (const property of ['width', 'height', 'max-width', 'max-height', 'left', 'top', 'box-sizing']) {
                frame.style.removeProperty(property);
            }
        });
        handle.addEventListener('pointerdown', onPointerDown);
        handle.addEventListener('pointermove', onPointerMove);
        handle.addEventListener('pointerup', onPointerUp);
        handle.addEventListener('pointercancel', onPointerUp);
        handle.addEventListener('dragstart', (event) => event.preventDefault());
    }

    /** Required. Subclass fills the modal body content. */
    protected abstract buildBody(container: HTMLElement): void;

    /** Optional. Override to return a footer element (modal-footer class is added automatically). */
    protected buildFooter(): HTMLElement | null {
        return null;
    }

    /** Override to handle Escape key. Default: close the modal. */
    protected onEscapeKey(_event: Event): void {
        this.close();
    }

    /** Override to handle backdrop click. Default: close the modal. */
    protected onBackdropClick(_event: MouseEvent): void {
        this.close();
    }

    /** Override to handle X button click. Default: close the modal. */
    protected onCloseButtonClick(): void {
        this.close();
    }

    /** Override for cleanup before DOM removal (dispose terminals, close sockets, etc.). */
    protected onBeforeClose(): void {}

    /** Insert a button into the header controls at the far left, keeping the
     *  theme toggle + close X together on the right for consistent UX across modals. */
    protected addHeaderButton(btn: HTMLElement): void {
        this.headerControls.insertBefore(btn, this.headerControls.firstChild);
    }

    /**
     * Open a child dialog bound to this modal's lifetime: every modal built
     * while `open` runs is closed when this one closes, whichever way that is.
     * `open` is the child's usual opener (`new X(...)`, `X.confirm()`), so the
     * child needs no knowledge of its parent. A child whose answer arrives as a
     * promise must settle it when closed unanswered, so nothing awaits forever.
     */
    protected openChild<T>(open: () => T): T {
        const previous = Modal.openingParent;
        Modal.openingParent = this;
        try {
            return open();
        } finally {
            Modal.openingParent = previous;
            // Opened after this modal began closing: there is nothing to answer for.
            if (this.closeStarted) this.closeChildren();
        }
    }

    /**
     * `openChild` for a child that answers with a promise. Resolves to
     * `unanswered` -- which the caller must treat as doing nothing -- if this
     * modal has begun closing by the time the answer would be acted on,
     * including an answer the user gave just before it closed.
     */
    protected askChild<T>(ask: () => Promise<T>, unanswered: T): Promise<T> {
        return this.openChild(ask).then((answer) => (this.closeStarted ? unanswered : answer));
    }

    private adopt(child: Modal): Modal {
        this.openChildren.add(child);
        return this;
    }

    /** Detach from the parent and close any open children; the first thing close() does. */
    private releaseFamily(): void {
        this.closeStarted = true;
        this.parentModal?.openChildren.delete(this);
        this.parentModal = null;
        this.closeChildren();
    }

    private closeChildren(): void {
        const children = [...this.openChildren];
        this.openChildren.clear();
        for (const child of children) child.close();
    }

    /**
     * Close the modal after `ms` (an error message left up long enough to read).
     * Closing it any other way first cancels the timed close, and on a modal
     * that has already closed this schedules nothing.
     */
    protected closeAfter(ms: number): void {
        if (this.closed) return;
        clearTimeout(this.closeTimer);
        this.closeTimer = setTimeout(() => this.close(), ms);
    }

    /** Cancel a pending closeAfter() without closing (e.g. the user chose Retry). */
    protected cancelCloseAfter(): void {
        clearTimeout(this.closeTimer);
        this.closeTimer = undefined;
    }

    /**
     * Close the modal. Calls onBeforeClose, triggers exit animation, removes from DOM, fires callback.
     * Only the first call does anything: a timed close that fires after the user
     * closed the modal, or a stream disconnect that arrives after its own stop,
     * must not run the teardown or the onClose callback a second time.
     */
    public close(result?: unknown): void {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.closeTimer);
        this.closeTimer = undefined;
        this.releaseFamily();
        this.onBeforeClose();
        this.dialog.close();
        // Remove from DOM after exit transition completes (200ms matches CSS)
        this.dialog.addEventListener('transitionend', () => this.dialog.remove(), { once: true });
        // Fallback: remove after 250ms if transitionend doesn't fire (e.g., reduced motion)
        setTimeout(() => {
            if (this.dialog.parentElement) this.dialog.remove();
        }, 250);
        this.options.onClose?.(result);
    }
}
