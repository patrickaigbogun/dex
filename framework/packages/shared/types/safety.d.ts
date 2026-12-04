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
/**
 * Validates that `relPath` is a safe relative path (no null bytes, backslashes,
 * leading `/`, or `..` traversal) and returns the resolved path inside `baseDir`.
 */
export declare function assertSafeRelativePath(baseDir: string, relPath: string): string;
