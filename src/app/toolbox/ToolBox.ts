import type { ToolBoxElement } from './ToolBoxElement';

export interface ToolBoxGroup {
    label: string;
    items: ToolBoxElement<any>[];
}

/**
 * The stream control rail.
 *
 * The holder keeps its historical `.control-buttons-list.control-wrapper`
 * classes so every existing selector (and the device E2E suite) still finds
 * the buttons. Inside it, controls are grouped and the body can be collapsed;
 * the toggle is a button, not a second rail, so a desktop stream opens with
 * every control visible.
 */
export class ToolBox {
    private readonly holder: HTMLElement;
    private readonly toggle: HTMLButtonElement;
    private collapsed = false;

    constructor(list: ToolBoxElement<any>[] | ToolBoxGroup[]) {
        this.holder = document.createElement('div');
        this.holder.classList.add('control-buttons-list', 'control-wrapper');

        const groups: ToolBoxGroup[] =
            list.length > 0 && 'items' in (list[0] as ToolBoxGroup)
                ? (list as ToolBoxGroup[])
                : [{ label: 'Controls', items: list as ToolBoxElement<any>[] }];

        const dock = document.createElement('div');
        dock.className = 'stream-dock';

        const head = document.createElement('div');
        head.className = 'stream-dock-head';

        this.toggle = document.createElement('button');
        this.toggle.type = 'button';
        this.toggle.className = 'control-button stream-dock-toggle';
        this.toggle.addEventListener('click', () => this.setCollapsed(!this.collapsed));
        head.appendChild(this.toggle);

        const body = document.createElement('div');
        body.className = 'stream-dock-body';

        for (const group of groups) {
            const section = document.createElement('section');
            section.className = 'stream-dock-group';
            section.setAttribute('role', 'group');
            section.setAttribute('aria-label', group.label);
            const items = document.createElement('div');
            items.className = 'stream-dock-items';
            for (const item of group.items) {
                for (const el of item.getAllElements()) {
                    items.appendChild(el);
                }
            }
            section.appendChild(items);
            body.appendChild(section);
        }

        dock.append(head, body);
        this.holder.appendChild(dock);
        this.updateToggle();

        // Touch devices open collapsed; a desktop stream opens with every
        // control visible. Guarded because jsdom has no matchMedia.
        if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) {
            this.setCollapsed(true);
        }
    }

    public getHolderElement(): HTMLElement {
        return this.holder;
    }

    public setCollapsed(collapsed: boolean): void {
        this.collapsed = collapsed;
        this.holder.classList.toggle('collapsed', collapsed);
        this.updateToggle();
    }

    public isCollapsed(): boolean {
        return this.collapsed;
    }

    private updateToggle(): void {
        const label = this.collapsed ? 'Show controls' : 'Hide controls';
        this.toggle.title = label;
        this.toggle.setAttribute('aria-label', label);
        this.toggle.setAttribute('aria-expanded', String(!this.collapsed));
        this.toggle.textContent = this.collapsed ? '›' : '‹';
    }
}
