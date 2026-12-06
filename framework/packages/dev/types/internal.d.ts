export declare const CONFIG_CANDIDATES: readonly ["config/core/index.ts", "config/core/index.js", "config/core/index.mjs", "config/core/index.json", "dex.config.ts", "dex.config.js", "dex.config.mjs", "dex.config.json", "dex.config.cjs", "config/dex.config.ts", "config/dex.config.js", "config/dex.config.mjs", "config/dex.config.json", "config/dex.config.cjs"];
export declare const API_ENTRY_CANDIDATES: readonly ["routes/api/index.ts", "routes/api/index.js", "routes/api.ts", "routes/api.js"];
export declare const CLOUDFLARE_ASSETSIGNORE_CONTENT = "server\nserver.exe\n__ssg\n__ppr/\n*.map\n";
export declare function loadDevProjectConfig(rootDir: string): Promise<Record<string, any>>;
/**
 * Validate a relative or root-contained directory path via `assertSafeRelativePath`.
 */
export declare function resolveSafeSubdir(rootDir: string, targetDir: string, label?: string): string;
/**
 * Resolve and validate `config.build.outDir` (defaulting to `'build'`) via `assertSafeRelativePath`.
 */
export declare function resolveSafeBuildDir(rootDir: string, cfg: Record<string, any>): {
    outDirRel: string;
    buildDir: string;
};
export declare function resolveConfigEntryRel(rootDir: string): string | null;
export declare function resolveApiEntryRel(rootDir: string): string | null;
export declare function computeShortHash(filePath: string): Promise<string | null>;
export declare function applyCacheBustingToHtml(html: string, clientHash: string | null, cssHash: string | null): string;
export declare function collectHtmlFiles(dir: string, opts?: {
    excludePrefixes?: readonly string[];
}): Promise<string[]>;
export declare function updateBuildHtmlCacheBusting(buildDir: string, clientHash: string | null, cssHash: string | null, opts?: {
    excludePrefixes?: readonly string[];
}): Promise<void>;
export declare function formatBuildLogs(logs: Array<{
    message: string;
    position?: {
        file?: string;
        line?: number;
        column?: number;
    } | null;
}>): string;
export declare function hasTailwindInstalled(rootDir: string): boolean;
export declare function ensureTailwindAvailable(rootDir: string): void;
