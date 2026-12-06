import type { DexServerConfig } from './config';
export declare const API_ENTRY_CANDIDATES: readonly ["routes/api/index.ts", "routes/api/index.js", "routes/api.ts", "routes/api.js"];
export declare function resolveApiEntry(rootDir: string): string | null;
/**
 * Normalize an API mount prefix: ensure a leading `/`, and strip trailing `/`
 * unless the normalized prefix is `'/'`.
 */
export declare function normalizeApiPrefix(rawPrefix?: string): string;
export declare function mountApiRoutes(app: any, apiMod: any, rawPrefix?: string): any;
export declare const loggerCleanups: WeakMap<object, () => void>;
export declare function mountServerLogger(app: any, resolvedRoot: string, logging: DexServerConfig['logging'], opts?: {
    ignore?: (pathname: string) => boolean;
}): {
    app: any;
    cleanup: () => void;
};
