import type { BunPlugin } from 'bun';
export type DexTaskOptions = {
    rootDir: string;
    defineArgs?: string[];
    define?: Record<string, string>;
    plugins?: BunPlugin[];
    noWatch?: boolean;
    outdir?: string;
    minify?: boolean;
};
export type ResolvedProjectPaths = {
    isLegacy: boolean;
    clientEntry: string;
    outRoutesTs: string;
    outRoutesJson: string;
    outLayoutsTs: string;
    serverDevEntry: string;
    serverProdEntry: string;
};
/**
 * Resolve project entrypoints and generated artifact paths, preserving legacy `core/` compatibility.
 */
export declare function resolveProjectPaths(rootDir: string): ResolvedProjectPaths;
export declare function ensureGeneratedClientEntry(rootDir: string, paths?: {
    isLegacy: boolean;
    clientEntry: string;
}): Promise<void>;
/**
 * Bun bundler plugin that strips server-only `loader` exports from page modules
 * so `Bun.build()` drops unused server-only imports and secrets from client bundles.
 */
export declare function createStripLoaderPlugin(pagesDirAbs: string): BunPlugin;
export declare function dexPrepareBuild({ rootDir }: DexTaskOptions): Promise<void>;
export declare function dexBuildClient({ rootDir, defineArgs, define, plugins, outdir, minify, }: DexTaskOptions): Promise<void>;
/**
 * Compile the standalone production server binary in-process using `Bun.build({ compile })`.
 */
export declare function dexBuildServer({ rootDir }: DexTaskOptions): Promise<void>;
export declare function dexBuild({ rootDir, defineArgs }: DexTaskOptions): Promise<void>;
export declare function dexDev({ rootDir, defineArgs, noWatch }: DexTaskOptions): Promise<void>;
export type DexPrerenderOptions = DexTaskOptions & {};
export declare function dexPrerender({ rootDir }: DexPrerenderOptions): Promise<void>;
