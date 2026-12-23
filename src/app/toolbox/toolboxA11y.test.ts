// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import SvgImage from '../ui/SvgImage';
import { ToolBoxButton } from './ToolBoxButton';
import { ToolBoxCheckbox } from './ToolBoxCheckbox';

/**
 * The icon modules are webpack asset imports; vitest has no asset pipeline, so
 * `SvgImage.create` gets a stub element. These tests are about the control
 * wiring, not the glyph.
 */
function stubIcon(): void {
    vi.spyOn(SvgImage, 'create').mockReturnValue(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('stream toolbox accessibility', () => {
    it('gives icon buttons a type and an accessible name', () => {
        stubIcon();
        const button = new ToolBoxButton('Home', SvgImage.Icon.HOME);
        const el = button.getElement();
        expect(el.type).toBe('button');
        expect(el.getAttribute('aria-label')).toBe('Home');
        expect(el.title).toBe('Home');
    });

    it('gives checkbox controls an accessible name and keeps the input associated with its label', () => {
        stubIcon();
        const check = new ToolBoxCheckbox('Capture keyboard', SvgImage.Icon.KEYBOARD, 'capture_keyboard_x');
        const input = check.getElement();
        expect(input.type).toBe('checkbox');
        expect(input.getAttribute('aria-label')).toBe('Capture keyboard');
        expect(input.id).toBe('input_capture_keyboard_x');

        const label = check.getAllElements()[1];
        expect(label?.getAttribute('for')).toBe(input.id);
        expect(label?.getAttribute('title')).toBe('Capture keyboard');
    });
});
