export interface LoadConfigOptions {
    docsPath?: string;
    label?: string;
}
export interface LoadedConfigFile<T = Record<string, unknown>> {
    path: string;
    config: T;
}
/**
 * Checks each candidate config path under `rootDir` in order and loads the first match.
 * Parses `.json` via `Bun.file(p).text()` and dynamically imports `.ts/.js/.mjs/.cjs`
 * modules with a cache-busting query string, unwrapping `default`, `dexConfig`, or `config`.
 * Returns `null` if no candidate file exists; throws via `formatDexError` if loading fails.
 */
export declare function loadConfigFile<T = Record<string, unknown>>(rootDir: string, candidates: readonly string[], opts?: LoadConfigOptions): Promise<LoadedConfigFile<T> | null>;
