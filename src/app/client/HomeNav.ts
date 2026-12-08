import { SettingsModal } from './SettingsModal';

/**
 * In-page navigation for the home screen: Devices, Add a device, and
 * Dependencies. Anchors only — nothing is hidden behind a tab, so every
 * section (and every selector the E2E suite uses) stays mounted and visible.
 *
 * Settings is still the gear in the top bar; Dependencies opens the existing
 * Settings dialog on its Dependencies tab.
 */
export class HomeNav {
    private readonly el: HTMLElement;

    constructor() {
        const nav = document.createElement('nav');
        nav.className = 'home-nav';
        nav.setAttribute('aria-label', 'Home sections');

        nav.appendChild(this.link('devices', 'Devices'));
        nav.appendChild(this.link('discovery-panel', 'Add a device'));

        const dependencies = document.createElement('button');
        dependencies.type = 'button';
        dependencies.className = 'home-nav-link home-nav-dependencies';
        dependencies.textContent = 'Dependencies';
        dependencies.addEventListener('click', () => new SettingsModal({ initialTab: 'dependencies' }));
        nav.appendChild(dependencies);

        this.el = nav;
    }

    public getElement(): HTMLElement {
        return this.el;
    }

    private link(id: string, label: string): HTMLAnchorElement {
        const a = document.createElement('a');
        a.className = 'home-nav-link';
        a.href = `#${id}`;
        a.textContent = label;
        return a;
    }
}
