export declare const DEFAULT_DEX_SITE_URL = "https://framework.dexx.systems";
export declare function getDexSiteUrl(): string;
export declare function getDexDocsBaseUrl(): string;
export declare function dexDocsUrl(subpath?: string): string;
export declare const DEX_DOCS_BASE_URL: string;
export interface DexErrorOptions {
    message: string;
    fix?: string;
    docsPath?: string;
    cause?: unknown;
}
/**
 * Creates a standardized Dex `Error` with optional `Fix:` / `Docs:` guidance and `{ cause }`.
 */
export declare function formatDexError(opts: DexErrorOptions): Error;
/**
 * Creates an actionable error when an optional peer dependency is missing.
 */
export declare function missingPeerDepError(pkgName: string, feature: string): Error;
