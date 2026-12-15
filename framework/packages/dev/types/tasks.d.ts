import type { BunPlugin } from 'bun';
import { generateIndexHtml, type GenerateIndexHtmlOptions } from '@dex/shared';
export type DexTaskOptions = {
    rootDir: string;
    defineArgs?: string[];
    define?: Record<string, string>;
    plugins?: BunPlugin[];
    noWatch?: boolean;
    outdir?: string;
    minify?: boolean;
    splitting?: boolean;
    sourcemap?: boolean | 'inline' | 'external' | 'linked' | 'none';
};
export type ResolvedProjectPaths = {
    pagesDir: string;
    layoutsDir: string;
    clientEntry: string;
    outRoutesTs: string;
    outRoutesJson: string;
    outLayoutsTs: string;
    serverDevEntry: string;
    serverProdEntry: string;
};
/**
 * Resolve project entrypoints and generated artifact paths, honoring `config.router.*` overrides.
 */
export declare function resolveProjectPaths(rootDir: string, cfg?: Record<string, any>): ResolvedProjectPaths;
export declare function resolveGlobalLayoutPath(rootDir: string, layoutsDirRel: string): string | null;
export declare function ensureGeneratedClientEntry(rootDir: string, paths?: ResolvedProjectPaths, cfg?: Record<string, any>): Promise<void>;
export { generateIndexHtml, type GenerateIndexHtmlOptions };
export declare function stripLoaderExports(source: string, filePath?: string): string;
/**
 * Bun bundler plugin that strips server-only `loader` exports from page modules
 * so `Bun.build()` drops unused server-only imports and secrets from client bundles.
 */
export declare function createStripLoaderPlugin(pagesDirAbs: string): BunPlugin;
export declare function dexPrepareBuild({ rootDir }: DexTaskOptions): Promise<void>;
export declare function dexBuildClient({ rootDir, defineArgs, define, plugins, outdir, minify, splitting, sourcemap, }: DexTaskOptions): Promise<void>;
/**
 * Compile the standalone production server binary in-process using `Bun.build({ compile })`.
 */
export declare function dexBuildServer({ rootDir, minify, sourcemap }: DexTaskOptions): Promise<void>;
export declare function dexBuild({ rootDir, defineArgs, minify, splitting, sourcemap, }: DexTaskOptions): Promise<void>;
export declare function dexDev({ rootDir, defineArgs, noWatch }: DexTaskOptions): Promise<void>;
export type DexPrerenderOptions = DexTaskOptions & {
    /** Optional delay in milliseconds after React's initial shell flush before aborting PPR boundaries. */
    pprAbortDelayMs?: number;
};
export declare function dexPrerender({ rootDir, pprAbortDelayMs }: DexPrerenderOptions): Promise<void>;
