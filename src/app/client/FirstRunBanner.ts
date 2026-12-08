import type { FirstRunStatus } from '../../common/ConfigEvents';
import type { DependencyInfo } from '../../common/DependencyTypes';
import { DependencyStatus } from '../../common/DependencyTypes';
import { onAdminAccessLost } from './adminAccess';
import { adminApiReachable } from './adminGate';

const POLL_INTERVAL_MS = 15_000;

export class FirstRunBanner {
    private container: HTMLElement;
    private retryButton: HTMLButtonElement | null = null;
    private pollHandle: ReturnType<typeof setInterval> | null = null;
    /** Removes the admin-access-lost listener `startPolling` adds. */
    private stopListening: (() => void) | null = null;

    constructor() {
        this.container = document.createElement('div');
        this.container.className = 'first-run-banner';
        this.container.style.display = 'none';
    }

    /**
     * `runtime` is the envelope from GET /api/config, when the caller has one.
     *
     * GET /api/dependencies is admin-gated at the top of its handler, so a caller the admin API
     * will not answer would poll a 403 every 15 s on a completely healthy app (item 81). When it is
     * unreachable, mount inert: no first fetch, no interval. AdminScopeBanner sits directly above
     * and already explains why the admin surface is quiet — a second copy of that sentence here
     * would be noise, not information.
     */
    static async create(runtime?: Pick<FirstRunStatus, 'adminScope' | 'callerIsLocal'>): Promise<FirstRunBanner> {
        const banner = new FirstRunBanner();
        if (runtime && !adminApiReachable(runtime)) return banner;
        await banner.refresh();
        banner.startPolling();
        return banner;
    }

    getElement(): HTMLElement {
        return this.container;
    }

    /**
     * Tear down: stop the background poll interval so it doesn't keep firing
     * (and keep this instance alive) after the banner is removed from the DOM.
     */
    destroy(): void {
        this.stopPolling();
    }

    private startPolling(): void {
        if (this.pollHandle !== null) return;
        // As DependencyAlertCard: no tick after this page loses its admin access.
        this.stopListening = onAdminAccessLost(() => {
            this.container.style.display = 'none';
            this.stopPolling();
        });
        this.pollHandle = setInterval(() => {
            void this.refresh();
        }, POLL_INTERVAL_MS);
    }

    private stopPolling(): void {
        if (this.pollHandle !== null) {
            clearInterval(this.pollHandle);
            this.pollHandle = null;
        }
        this.stopListening?.();
        this.stopListening = null;
    }

    private async refresh(): Promise<void> {
        try {
            const res = await fetch('/api/dependencies');
            if (res.status === 403) {
                // Refused: the admin API no longer answers this page. Stop
                // rather than be refused every 15 s (0.5.5).
                this.container.style.display = 'none';
                this.stopPolling();
                return;
            }
            const deps: DependencyInfo[] = await res.json();
            const pending = FirstRunBanner.pendingDeps(deps);
            if (pending.length === 0) {
                this.container.style.display = 'none';
                this.stopPolling();
                return;
            }
            this.render(pending);
        } catch {
            this.container.style.display = 'none';
        }
    }

    /**
     * The dependencies whose absence means setup is genuinely incomplete.
     *
     * `deferInstall` ones are excluded, and that exclusion is load-bearing
     * rather than cosmetic. `resolveStatus` sets `Unknown` for anything with no
     * installed version, so a dependency fetched on first use -- mkcert -- sits
     * permanently in `installedVersion === null` + `Unknown` and matched this
     * filter forever. The result was a standing warning banner naming a
     * dependency that is not pending at all: it is waiting, correctly, for
     * someone to enable HTTPS. Nothing the user could do would clear it except
     * generating a certificate they may not want.
     *
     * A deferred dependency that FAILS while being fetched on demand is a real
     * error, but it is not this banner's job -- the panel that triggered the
     * install reports it, and this banner is specifically about first-run
     * completeness.
     */
    private static pendingDeps(deps: DependencyInfo[]): DependencyInfo[] {
        return deps.filter(
            (d) =>
                !d.deferInstall &&
                d.installedVersion === null &&
                (d.status === DependencyStatus.Error || d.status === DependencyStatus.Unknown),
        );
    }

    private render(pending: DependencyInfo[]): void {
        const names = pending.map((d) => d.displayName).join(', ');
        this.container.innerHTML = `
            <div class="first-run-banner-inner">
                <span class="first-run-banner-icon">⚠</span>
                <span class="first-run-banner-text" role="status" aria-live="polite"></span>
                <button class="first-run-banner-retry" type="button">Retry</button>
            </div>
        `;
        // Inject the (server-supplied) dependency names as text, never as markup.
        const textEl = this.container.querySelector('.first-run-banner-text');
        if (textEl) {
            textEl.textContent = `Setup incomplete — ${names} failed to download. Check your network connection.`;
        }
        this.retryButton = this.container.querySelector('.first-run-banner-retry');
        this.retryButton?.addEventListener('click', () => this.onRetry());
        this.container.style.display = 'block';
    }

    private async onRetry(): Promise<void> {
        if (!this.retryButton) return;
        const btn = this.retryButton;
        const originalText = btn.textContent ?? 'Retry';
        btn.disabled = true;
        btn.textContent = 'Retrying…';
        try {
            await fetch('/api/dependencies/retry-install', { method: 'POST' });
        } catch {
            // Swallow fetch errors — we refresh below and re-render from truth.
        }
        btn.disabled = false;
        btn.textContent = originalText;
        await this.refresh();
    }
}
