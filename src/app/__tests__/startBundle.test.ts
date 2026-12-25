import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What the home page loads before it does anything: every module index.ts
 * reaches through static imports. The WebCodecs player, with its bitstream
 * parsers, is a chunk of its own that index.ts asks for with `import()`; one
 * static import of it from anywhere in this graph puts it all in the start
 * bundle, and nothing else would say so.
 */
const APP = path.resolve('src', 'app');

/** The modules `file` imports for their values: not `import type`, not `import()`. */
function staticImports(file: string): string[] {
    const source = fs.readFileSync(file, 'utf8');
    const found = source.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?'(\.[^']+)'/gm);
    return [...found].flatMap(([, specifier]) => {
        const base = path.resolve(path.dirname(file), specifier!);
        return [`${base}.ts`, path.join(base, 'index.ts')].filter((candidate) => fs.existsSync(candidate)).slice(0, 1);
    });
}

function reachableFrom(entry: string): Set<string> {
    const seen = new Set<string>();
    const queue = [entry];
    for (let file = queue.pop(); file; file = queue.pop()) {
        if (seen.has(file)) continue;
        seen.add(file);
        queue.push(...staticImports(file));
    }
    return new Set([...seen].map((file) => path.relative(APP, file).replaceAll(path.sep, '/')));
}

describe('the start bundle', () => {
    const modules = reachableFrom(path.join(APP, 'index.ts'));

    it('has the config-stream dialog, so this scan follows the imports', () => {
        expect(modules).toContain('googDevice/client/ConfigureScrcpy.ts');
        expect(modules).toContain('player/BasePlayer.ts');
    });

    it('leaves the WebCodecs player to be loaded on demand', () => {
        expect(modules).not.toContain('player/WebCodecsPlayer.ts');
        expect(modules).not.toContain('player/BaseCanvasBasedPlayer.ts');
    });
});
