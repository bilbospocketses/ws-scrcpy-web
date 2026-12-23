import type { FirstRunStatus } from '../../common/ConfigEvents';
import { onRemoteAdminChanged } from './adminAccess';

const POLL_INTERVAL_MS = 30_000;

export type BannerState = 'hidden' | 'local-actionable' | 'local-readonly';

/**
 * Which banner, if any, this envelope calls for.
 *
 * `adminScope` absent means a server older than the guard: show nothing rather than claim a posture
 * we cannot verify. Pure and exported so the decision is testable without a DOM.
 *
 * `remote` shows nothing since 0.5.5. Remote admin without sign-in is a setting now, a checkbox on
 * Settings → Users that turns it off as well as on, and its warning lives under that checkbox. The
 * home page used to carry it as a banner nobody could dismiss or act on.
 */
export function bannerStateFor(runtime: FirstRunStatus): BannerState {
    switch (runtime.adminScope) {
        case 'authenticated':
        case 'remote':
            return 'hidden';
        case 'local':
            return runtime.callerIsLocal ? 'local-actionable' : 'local-readonly';
        default:
            return 'hidden';
    }
}

/**
 * Tells the user which admin posture the server is in, and offers the two ways out.
 *
 * Informational to everyone, actionable only from loopback. In open mode there is no auth, so a
 * card with a working "enable" button would render for an attacker too — a switch that turns off
 * the lock, mounted on the outside of the door. Remote callers get the same wording and no buttons.
 *
 * Every node is built with createElement/textContent, never innerHTML: the envelope is
 * server-supplied and FirstRunBanner already carries an XSS test for the same reason.
 */
export class AdminScopeBanner {
    private container: HTMLElement;
    private pollHandle: ReturnType<typeof setInterval> | null = null;
    /** Bumped by every /api/config read; a read that is no longer the latest does not render. */
    private refreshSeq = 0;
    /** Unsubscribes the remote-admin-saved listener; null until polling starts. */
    private stopListening: (() => void) | null = null;
    /** Per-user "don't show again", seeded from /api/settings. */
    private dismissed = false;

    constructor() {
        this.container = document.createElement('div');
        this.container.className = 'admin-scope-banner';
        this.container.setAttribute('role', 'region');
        this.container.setAttribute('aria-label', 'Admin access');
        this.container.style.display = 'none';
    }

    static async create(): Promise<AdminScopeBanner> {
        const banner = new AdminScopeBanner();
        await banner.seedDismissal();
        await banner.refresh();
        banner.startPolling();
        return banner;
    }

    /**
     * Read the per-user "don't show again" flag before the first render, so a
     * dismissed banner never flashes on load.
     *
     * `loadGlobal()` memoizes, so this shares the /api/settings read the boot
     * sequence already makes rather than adding one. On failure the banner shows
     * — the safe direction for a security notice.
     */
    private async seedDismissal(): Promise<void> {
        try {
            const { settingsService } = await import('./SettingsService');
            const prefs = await settingsService.loadGlobal();
            this.dismissed = prefs['adminScopeBannerDismissed'] === true;
        } catch {
            this.dismissed = false;
        }
    }

    /**
     * Mount-friendly sibling of `create()`: kicks off the first refresh and the poll without making
     * the caller await. `index.ts` inserts the element synchronously so the two banners' order is
     * deterministic, then calls this.
     */
    start(): void {
        void (async () => {
            await this.seedDismissal();
            await this.refresh();
        })();
        this.startPolling();
    }

    getElement(): HTMLElement {
        return this.container;
    }

    destroy(): void {
        if (this.pollHandle !== null) {
            clearInterval(this.pollHandle);
            this.pollHandle = null;
        }
        this.stopListening?.();
        this.stopListening = null;
    }

    /**
     * The 30 s poll catches a change made anywhere (another device, the env
     * var); a save in THIS page's Settings is acted on at once, through
     * REMOTE_ADMIN_CHANGED_EVENT, so turning remote admin on hides the banner
     * and turning it off brings it back without a reload (0.5.9).
     */
    private startPolling(): void {
        if (this.pollHandle !== null) return;
        this.pollHandle = setInterval(() => {
            void this.refresh();
        }, POLL_INTERVAL_MS);
        this.stopListening = onRemoteAdminChanged(() => {
            void this.refresh();
        });
    }

    private async refresh(): Promise<void> {
        // Only the latest read renders: a poll that set off before a save can
        // answer after the save's own refresh, with the policy as it was.
        const seq = ++this.refreshSeq;
        try {
            const res = await fetch('/api/config');
            if (!res.ok || seq !== this.refreshSeq) return;
            const envelope = (await res.json()) as { runtime: FirstRunStatus };
            if (seq !== this.refreshSeq) return;
            this.render(envelope.runtime);
        } catch {
            // A transient fetch failure leaves the previous render in place.
        }
    }

    /** Exported behaviour for tests: render the banner for one envelope. */
    render(runtime: FirstRunStatus): void {
        const state = bannerStateFor(runtime);
        this.container.replaceChildren();
        if (state === 'hidden' || this.dismissed) {
            this.container.style.display = 'none';
            delete this.container.dataset['state'];
            return;
        }
        this.container.style.display = '';
        this.container.dataset['state'] = state;

        const title = document.createElement('strong');
        const body = document.createElement('p');

        if (state === 'local-readonly') {
            title.textContent = 'Admin actions are disabled for remote clients.';
            body.textContent =
                'This server has no sign-in configured. To manage it, open this page on the machine ' +
                'running the server — or set WS_SCRCPY_ALLOW_REMOTE_ADMIN=1.';
            // Instructions, never buttons: in open mode there is no auth, so a
            // working "enable" control here would render for an attacker too —
            // a switch that turns off the lock, mounted outside the door.
            const readOnlyActions = document.createElement('div');
            readOnlyActions.className = 'admin-scope-banner__actions';
            readOnlyActions.appendChild(this.buildDismissButton());
            this.container.append(title, body, readOnlyActions);
            return;
        }

        title.textContent = 'Admin actions are limited to this machine.';
        body.textContent =
            'No sign-in is configured, so anyone on your network can reach this server. Admin ' +
            'actions — users, configuration, shutdown — are restricted to this machine as a result.';

        const actions = document.createElement('div');
        actions.className = 'admin-scope-banner__actions';

        const signIn = document.createElement('button');
        signIn.type = 'button';
        signIn.className = 'admin-scope-banner__primary';
        signIn.textContent = 'Set up sign-in';

        signIn.addEventListener('click', () => {
            void this.onSetUpSignIn();
        });

        const allow = document.createElement('button');
        allow.type = 'button';
        allow.className = 'admin-scope-banner__secondary';
        allow.textContent = 'Allow remote admin without sign-in';
        allow.addEventListener('click', () => {
            void this.onAllowRemoteAdmin();
        });

        actions.append(signIn, allow, this.buildDismissButton());
        this.container.append(title, body, actions);
    }

    private buildDismissButton(): HTMLButtonElement {
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'admin-scope-banner__dismiss';
        dismiss.textContent = 'Dismiss';
        dismiss.addEventListener('click', () => {
            void this.dismiss();
        });
        return dismiss;
    }

    /**
     * Per-user, server-side (not localStorage), so it follows the operator to
     * another browser — and so "reset welcome and bookmark prompts" can undo it.
     */
    private async dismiss(): Promise<void> {
        this.dismissed = true;
        this.container.style.display = 'none';
        await fetch('/api/settings', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ adminScopeBannerDismissed: true }),
        });
    }

    /**
     * Open the surface that owns sign-in setup.
     *
     * The Users section is that surface: creating the first admin WITH a password is what runs
     * lockdown and flips `authEnabled` (see UsersApi). There is no direct per-section entry point
     * on SettingsModal yet, so this opens Settings and the user lands one scroll away.
     *
     * POST /api/auth/enable is operator-gated, so a remote caller could not complete this even if
     * the button were forged into their page.
     */
    private async onSetUpSignIn(): Promise<void> {
        const { SettingsModal } = await import('./SettingsModal');
        new SettingsModal();
    }

    /**
     * Declining the warning is not a dead end — it routes to the recommended path. The card exists
     * to move people toward sign-in; someone who backs out of the risky option is exactly who
     * should be shown the safe one.
     */
    private async onAllowRemoteAdmin(): Promise<void> {
        const { RemoteAdminWarningModal } = await import('./RemoteAdminWarningModal');
        const accepted = await RemoteAdminWarningModal.confirm();
        if (!accepted) {
            void this.onSetUpSignIn();
            return;
        }
        await fetch('/api/config', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ allowRemoteAdmin: true }),
        });
        await this.refresh();
    }
}
