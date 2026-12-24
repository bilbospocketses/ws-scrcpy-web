import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

// cwd = repo root under vitest; resolve repo-relative paths from there.
const read = (rel: string): string => fs.readFileSync(path.resolve(...rel.split('/')), 'utf8');

describe('focus accessibility (WCAG 2.4.7)', () => {
    it('does not blanket-remove focus outlines globally', () => {
        // A bare `:focus { outline: none }` strips the keyboard focus indicator
        // from every element that lacks its own. Components may still opt out via
        // a more specific selector (e.g. inputs that swap to a border highlight).
        expect(read('src/style/app.css')).not.toMatch(/(^|})\s*:focus\s*\{[^}]*outline\s*:\s*none/);
    });

    it('provides a global :focus-visible outline', () => {
        expect(read('src/style/app.css')).toMatch(/:focus-visible\s*\{[^}]*outline\s*:/);
    });
});

describe('document language (WCAG 3.1.1)', () => {
    it('embed.html declares a document language', () => {
        expect(read('public/embed.html')).toMatch(/<html[^>]*\blang=/i);
    });
});

describe('contrast (WCAG 1.4.3)', () => {
    /** A theme's color tokens from app.css, `#rrggbb` ones only. */
    const tokens = (theme: 'dark' | 'light'): Map<string, string> => {
        const css = read('src/style/app.css');
        const block = css.slice(css.indexOf(`[data-theme="${theme}"] {`)).match(/\{[^}]*\}/)![0];
        return new Map([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1]!, m[2]!]));
    };
    const luminance = (hex: string): number => {
        const [r, g, b] = [1, 3, 5].map((i) => {
            const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: string, b: string): number => {
        const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
        return (high! + 0.05) / (low! + 0.05);
    };

    it.each([
        ['dark', '.dep-update'],
        ['dark', '.dep-update:hover:not(:disabled)'],
        ['light', '.dep-update'],
        ['light', '.dep-update:hover:not(:disabled)'],
    ] as const)('the install and update buttons are readable in the %s theme (%s)', (theme, selector) => {
        const css = read('src/style/dependencies.css');
        const rule = css.slice(css.indexOf(`\n${selector} {`)).match(/\{[^}]*\}/)![0];
        const value = (property: string): string => {
            const name = rule.match(new RegExp(`[\\s;{]${property}:\\s*var\\((--[\\w-]+)\\);`))?.[1];
            const color = name && tokens(theme).get(name);
            if (!color) throw new Error(`${selector} sets no ${property} from a solid theme color`);
            return color;
        };
        expect(contrast(value('color'), value('background-color'))).toBeGreaterThanOrEqual(4.5);
    });
});

describe('reflow (WCAG 1.4.10)', () => {
    it('no auto-fill grid holds a fixed minimum column wider than a phone', () => {
        // `repeat(auto-fill, minmax(340px, 1fr))` never lays a column narrower than
        // 340px, so on a phone narrower than the column plus the page's padding the
        // grid overflows and the whole page scrolls sideways. Clamp the floor to the
        // container instead: `minmax(min(340px, 100%), 1fr)`.
        const grids = fs
            .readdirSync(path.resolve('src', 'style'))
            .filter((f) => f.endsWith('.css'))
            .flatMap((f) =>
                [...read(`src/style/${f}`).matchAll(/repeat\(\s*auto-(?:fill|fit)\s*,\s*minmax\(\s*([^,]+?)\s*,/g)].map(
                    (m) => `${f}: ${m[1]}`,
                ),
            );
        // Both known grids must be found, or an empty scan passes trivially.
        expect(grids.some((g) => g.startsWith('devicelist.css'))).toBe(true);
        expect(grids.some((g) => g.startsWith('home.css'))).toBe(true);
        expect(grids.filter((g) => /: [1-9][\d.]*(px|rem|em|ch)$/.test(g))).toEqual([]);
    });
});

describe('cascade hygiene (no !important war)', () => {
    it('home.css uses specificity, not !important, for the discovery buttons', () => {
        // Match the declaration form (`… !important;` / `… !important}`) so a
        // comment that merely mentions the word doesn't trip the guard.
        expect(read('src/style/home.css')).not.toMatch(/!important\s*[;}]/);
    });

    it('the .video cell is auto-sized without !important (#106)', () => {
        // Sizing is driven by grid + the canvas max-width/height caps; the device
        // resolution is exposed via --video-width/--video-height custom props.
        expect(read('src/style/ws-scrcpy.css')).not.toMatch(/(?:width|height):\s*auto\s*!important/);
    });
});

describe('reduced motion (WCAG 2.3.3)', () => {
    it('honours prefers-reduced-motion with a global reset in app.css (#103)', () => {
        expect(read('src/style/app.css')).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    });
});

describe('custom-property naming', () => {
    it('uses kebab-case for the visited-link var, not an underscore (#104)', () => {
        expect(read('src/style/app.css')).not.toMatch(/--link-color_visited/);
    });
});

describe('responsive header wrapping', () => {
    it('allows .discovery-header and .discovery-header-actions to wrap on narrow viewports', () => {
        const homeCss = read('src/style/home.css');
        const headerBlock = homeCss.match(/\.discovery-header\s*\{[^}]+\}/)?.[0] ?? '';
        expect(headerBlock).toMatch(/flex-wrap\s*:\s*wrap/);
        const actionsBlock = homeCss.match(/\.discovery-header-actions\s*\{[^}]+\}/)?.[0] ?? '';
        expect(actionsBlock).toMatch(/flex-wrap\s*:\s*wrap/);
    });
});
