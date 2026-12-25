import MinimizerPlugin from 'minimizer-webpack-plugin';
import path from 'path';
import { minify } from 'terser';
import type webpack from 'webpack';

/** What webpack gave terser while that was its default, up to 5.112. */
const TERSER_OPTIONS = { compress: { passes: 2 } };

/**
 * Named, because from 5.114 on webpack shrinks JavaScript with a minifier of its
 * own unless one is, and that one mixes up variables: a function put in place where
 * it is called got a parameter with the name of a variable that its argument uses.
 */
export const terserMinimizer = () =>
    new MinimizerPlugin({ minify: MinimizerPlugin.terserMinify, minimizerOptions: TERSER_OPTIONS });

const JAVASCRIPT = /\.[cm]?js$/;
/** The line the minimizer puts before a file whose license comments it moved to one beside it. */
const LICENSE_LINE = /^\/\*! For license information please see \S+ \*\/\n/;
/** What the minimizer can pass on as `ecma`, from what the target knows: the usual one here first. */
const ECMA_VERSIONS = [2020, 2017, 2015, 5] as const;

/**
 * Fails a build whose finished JavaScript is not what terser makes of it. It keeps
 * each file as webpack first hands it over, lets terser shrink that once more, and
 * compares the result with the file on the disk, byte for byte. So it does not
 * matter which other minifier a later webpack brings, what it is called or how it
 * gets in. Does nothing where nothing is shrunk, as in the development build.
 */
export class BuiltByTerserPlugin {
    apply(compiler: webpack.Compiler) {
        const name = 'BuiltByTerserPlugin';
        const { Compilation, WebpackError } = compiler.webpack;
        const unshrunk = new Map<string, { code: string; isModule: boolean | undefined }>();

        compiler.hooks.thisCompilation.tap(name, (compilation) => {
            unshrunk.clear();
            // Before every other step that works on the files.
            const stage = Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL - 1;
            compilation.hooks.processAssets.tap({ name, stage }, () => {
                for (const { name: file, source, info } of compilation.getAssets()) {
                    if (!JAVASCRIPT.test(file)) continue;
                    unshrunk.set(file, { code: source.source().toString(), isModule: info.javascriptModule });
                }
            });
        });

        compiler.hooks.afterEmit.tapPromise(name, async (compilation) => {
            if (!compiler.options.optimization.minimize) return;
            const fail = (message: string) => compilation.errors.push(new WebpackError(`${name}: ${message}`));
            const files = compilation
                .getAssets()
                .map((asset) => asset.name)
                .filter((file) => JAVASCRIPT.test(file));
            if (files.length === 0) fail('there is no JavaScript to check');
            for (const file of files) {
                const before = unshrunk.get(file);
                const finished = await readFinished(compiler, file);
                if (!before || !(await isFromTerser(file, before, finished.replace(LICENSE_LINE, '')))) {
                    fail(`${file} is not what terser makes of it`);
                }
            }
        });
    }
}

function readFinished(compiler: webpack.Compiler, file: string): Promise<string> {
    const fs = compiler.outputFileSystem;
    if (!fs) throw new Error('webpack has no file system for its output');
    return new Promise((resolve, reject) => {
        fs.readFile(path.join(compiler.outputPath, file), (err, data) => (err ? reject(err) : resolve(String(data))));
    });
}

async function isFromTerser(
    file: string,
    { code, isModule }: { code: string; isModule: boolean | undefined },
    finished: string,
): Promise<boolean> {
    for (const ecma of ECMA_VERSIONS) {
        const result = await minify(
            { [file]: code },
            {
                ...TERSER_OPTIONS,
                ecma,
                // The minimizer keeps arrow functions out of code for engines that have none.
                compress: { ...TERSER_OPTIONS.compress, ecma, ...(ecma === 5 && { arrows: false }) },
                ...(isModule !== undefined && { module: isModule }),
                format: { comments: false },
            },
        );
        if (result.code === finished) return true;
    }
    return false;
}
