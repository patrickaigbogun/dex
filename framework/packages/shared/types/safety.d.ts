/**
 * Strips leading/embedded C0 control characters and whitespace, then rejects
 * dangerous schemes (`javascript:`, `data:`, `vbscript:`) and protocol-relative
 * or backslash bypass prefixes (`//`, `/\`, `\/`, `\\`).
 */
export declare function hasUnsafeUrlScheme(raw: string): boolean;
/**
 * Allows relative paths (excluding `//`, `/\`, `\/`, `\\`) or explicit `http:` / `https:` URLs.
 */
export declare function isSafeHttpUrl(raw: string): boolean;
export interface SafeRelativePathOptions {
    allowRoot?: boolean;
}
/**
 * Validates that `relPath` is a safe relative path (no null bytes, backslashes,
 * leading `/`, `..` traversal, or symlink escapes) and returns the canonicalized
 * path inside `rootDir`. Rejects paths equal to `rootDir` (such as `.`) unless
 * `allowRoot` is `true`.
 */
export declare function assertSafeRelativePath(rootDir: string, relPath: string, opts?: SafeRelativePathOptions | boolean): string;
