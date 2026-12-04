export declare const DEX_DOCS_BASE_URL = "https://dex.dev/docs";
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
