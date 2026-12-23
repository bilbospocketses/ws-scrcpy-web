// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/SvgImage', () => ({
    default: {
        Icon: new Proxy({}, { get: (_target, key) => String(key) }),
        create: () => document.createElement('span'),
    },
}));

import SvgImage from '../ui/SvgImage';
import { ToolBox } from './ToolBox';
import { ToolBoxButton } from './ToolBoxButton';

afterEach(() => {
    document.body.innerHTML = '';
});

describe('ToolBox stream dock', () => {
    it('keeps controls under the historical holder and the supplied groups', () => {
        const box = new ToolBox([
            {
                label: 'Navigation',
                items: [new ToolBoxButton('Home', SvgImage.Icon.HOME)],
            },
        ]);
        const holder = box.getHolderElement();

        expect(holder.classList.contains('control-buttons-list')).toBe(true);
        expect(holder.classList.contains('control-wrapper')).toBe(true);
        expect(holder.querySelector('.stream-dock')).not.toBeNull();
        expect(holder.querySelector('.stream-dock-group')?.getAttribute('aria-label')).toBe('Navigation');
        expect(holder.querySelector('button[title="Home"]')).not.toBeNull();
    });

    it('collapses and expands from its toggle without removing controls', () => {
        const box = new ToolBox([{ label: 'Navigation', items: [new ToolBoxButton('Home', SvgImage.Icon.HOME)] }]);
        const holder = box.getHolderElement();
        const toggle = holder.querySelector<HTMLButtonElement>('.stream-dock-toggle')!;

        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(box.isCollapsed()).toBe(false);

        toggle.click();
        expect(box.isCollapsed()).toBe(true);
        expect(holder.classList.contains('collapsed')).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(toggle.title).toBe('Show controls');
        expect(holder.querySelector('button[title="Home"]')).not.toBeNull();

        toggle.click();
        expect(box.isCollapsed()).toBe(false);
        expect(holder.classList.contains('collapsed')).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(toggle.title).toBe('Hide controls');
    });
});
