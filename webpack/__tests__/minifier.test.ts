import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import MinimizerPlugin from 'minimizer-webpack-plugin';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import webpack from 'webpack';
import * as devConfig from '../ws-scrcpy-web.dev';
import * as prodConfig from '../ws-scrcpy-web.prod';

/**
 * From 5.114 on webpack shrinks JavaScript with a minifier of its own unless one
 * is named. That one put a function in place where it is called, together with an
 * argument that uses a variable of the caller, and gave a parameter the same short
 * name: `() => ctx.reload()` became a call on the button. The source was right, and
 * every unit test, which runs the source, was green.
 */

/** The shape that broke, without anything of the app. */
const SOURCE = `
async function wait(o) {
    while (o.now() < 9) {
        await o.sleep(1);
        if ((await o.probe()) === 'stale') return true;
    }
    return false;
}
async function restart(btn, ask, reload, isUnsaved) {
    if (!(await ask(isUnsaved()))) return;
    btn.disabled = true;
    const back = await wait({ probe: async () => 'stale', sleep: async () => {}, now: () => 0 });
    if (back) reload();
    else btn.text = 'not back';
}
globalThis.build = function build(ctx, store) {
    const btn = { name: 'button' };
    btn.click = () => restart(btn, ctx.ask, () => ctx.reload(), () => store.isDirty());
    return btn;
};
`;

interface Page {
    ask: () => Promise<boolean>;
    reload: () => void;
}
type Build = (page: Page, store: { isDirty: () => boolean }) => { click: () => Promise<void> };

/** How often the code reloads the page after one click: once, if it does what it says. */
async function reloadsOf(code: string): Promise<number> {
    const context = vm.createContext({});
    vm.runInContext(code, context);
    let reloads = 0;
    const page: Page = { ask: async () => true, reload: () => void reloads++ };
    await (context as { build: Build }).build(page, { isDirty: () => false }).click();
    return reloads;
}

type Configure = () => webpack.Configuration;
const NAMES = ['page', 'server', 'library, UMD', 'library, ESM', 'embed page'];
/** The five functions webpack-cli is given, each with its name. */
const configsOf = (module: unknown): [string, Configure][] =>
    (module as { default: Configure[] }).default.map((config, i) => [NAMES[i] ?? `number ${i}`, config]);
const PROD = configsOf(prodConfig);
const DEV = configsOf(devConfig);

const DIST = path.resolve(import.meta.dirname, '../../dist');
let dir = '';
let entry = '';

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-minifier-'));
    entry = path.join(dir, 'entry.ts');
    fs.writeFileSync(entry, SOURCE);
});

afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

/** What stands in dist: nothing here may change it. */
const distNow = (): string[] =>
    fs.existsSync(DIST)
        ? fs
              .readdirSync(DIST, { recursive: true, encoding: 'utf8' })
              .map((name) => `${name} ${fs.statSync(path.join(DIST, name)).mtimeMs}`)
        : [];

/**
 * Build the small source with a configuration as webpack-cli gets it. Other than
 * there: the entry, the folder it goes to, and no copies of the app's files, which
 * go to dist.
 */
async function build(
    config: webpack.Configuration,
    from = entry,
): Promise<{ code: string; errors: string[]; files: string[] }> {
    const out = fs.mkdtempSync(path.join(dir, 'out-'));
    const plugins = (config.plugins ?? []).filter((plugin) => !/^Copy/.test(plugin?.constructor.name ?? ''));
    const before = distNow();
    const stats = await new Promise<webpack.Stats>((resolve, reject) => {
        webpack({ ...config, entry: from, plugins, output: { ...config.output, path: out } }, (err, result) =>
            err || !result ? reject(err) : resolve(result),
        );
    });
    expect(distNow(), 'dist').toEqual(before);
    const file = path.join(out, String(config.output?.filename));
    return {
        code: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '',
        errors: (stats.toJson({ all: false, errors: true }).errors ?? []).map(({ message }) => message),
        files: fs.readdirSync(out),
    };
}

it('all five configurations are looked at', () => {
    expect(PROD.map(([name]) => name)).toEqual(NAMES);
    expect(DEV.map(([name]) => name)).toEqual(NAMES);
});

it('control: the small source itself reloads once', async () => {
    expect(await reloadsOf(SOURCE)).toBe(1);
});

describe.each(PROD)('the production build of the %s', (_name, config) => {
    it('names its minifier, and names terser', () => {
        const minimizers = (config().optimization?.minimizer ?? []) as unknown as {
            options: { minimizer: { implementation: unknown; options: unknown } };
        }[];
        expect(minimizers).toHaveLength(1);
        expect(minimizers[0]).toBeInstanceOf(MinimizerPlugin);
        const { implementation, options } = minimizers[0]!.options.minimizer;
        expect(implementation).toBe(MinimizerPlugin.terserMinify);
        // What webpack gave terser while that was its default.
        expect(options).toEqual({ compress: { passes: 2 } });
    });

    it('keeps apart two variables that get the same short name', async () => {
        const { code, errors } = await build(config());
        expect(errors).toEqual([]);
        expect(code, 'shrunk').not.toContain('isUnsaved');
        expect(await reloadsOf(code)).toBe(1);
    });

    it('fails when webpack picks the minifier itself', async () => {
        const { errors } = await build({ ...config(), optimization: {} });
        expect(errors).toEqual([expect.stringContaining('is not what terser makes of it')]);
    });
});

it('the check knows what is done to a file besides: an image named in it, a license, a part loaded later', async () => {
    const from = path.join(dir, 'more.ts');
    fs.writeFileSync(path.join(dir, 'dot.png'), 'an image, as far as webpack looks');
    fs.writeFileSync(path.join(dir, 'later.ts'), 'export const later = (first: number) => first + 1;\n');
    fs.writeFileSync(
        from,
        `import image from './dot.png';\n/*! a license */\nObject.assign(globalThis, { image, load: () => import('./later') });\n`,
    );
    const { code, errors, files } = await build(PROD[0]![1](), from);
    expect(errors).toEqual([]);
    const image = files.find((file) => file.endsWith('.png'));
    expect(image, 'the image').toBeDefined();
    expect(code).toContain(image);
    expect(files).toContain('bundle.js.LICENSE.txt');
    expect(files.filter((file) => file.endsWith('.js'))).toHaveLength(2);
});

it.each(DEV)('the development build of the %s is not shrunk', async (_name, config) => {
    const { code, errors } = await build(config());
    expect(errors).toEqual([]);
    expect(code).toContain('isUnsaved');
});
