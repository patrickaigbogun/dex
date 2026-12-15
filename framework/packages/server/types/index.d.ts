import { Elysia } from 'elysia';
import { type DexFontsConfig } from './fonts';
import { type DexHeadMeta } from './render';
export interface DexAssetsRouteOptions {
    assetsDir: string;
    publicDir?: string;
    apiPrefix?: string;
    cacheControlProd?: string;
    cacheControlDev?: string;
    cacheControlPublicProd?: string;
}
/**
 * Serve static assets from `assetsDir` at `/assets/*` and optionally safe root-level static files from `publicDir`.
 */
export declare function dexAssetsRoute(opts: DexAssetsRouteOptions): Elysia<"", {
    decorator: {};
    store: {};
    derive: {};
    resolve: {};
}, {
    typebox: {};
    error: {};
}, {
    schema: {};
    standaloneSchema: {};
    macro: {};
    macroFn: {};
    parser: {};
    response: {};
}, {
    assets: {
        "*": {
            get: {
                body: unknown;
                params: {
                    "*": string;
                } & {};
                query: unknown;
                headers: unknown;
                response: {
                    200: "Forbidden" | Bun.BunFile | "Bad asset path" | "Not Found";
                    422: {
                        type: "validation";
                        on: string;
                        summary?: string;
                        message?: string;
                        found?: unknown;
                        property?: string;
                        expected?: string;
                    };
                };
            };
        };
    };
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}> | Elysia<"", {
    decorator: {};
    store: {};
    derive: {};
    resolve: {};
}, {
    typebox: {};
    error: {};
}, {
    schema: {};
    standaloneSchema: {};
    macro: {};
    macroFn: {};
    parser: {};
    response: {};
}, {
    assets: {
        "*": {
            get: {
                body: unknown;
                params: {
                    "*": string;
                } & {};
                query: unknown;
                headers: unknown;
                response: {
                    200: "Forbidden" | Bun.BunFile | "Bad asset path" | "Not Found";
                    422: {
                        type: "validation";
                        on: string;
                        summary?: string;
                        message?: string;
                        found?: unknown;
                        property?: string;
                        expected?: string;
                    };
                };
            };
        };
    };
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {
        200: Response | "Forbidden" | Bun.BunFile | "Bad asset path" | "Not Found";
    };
}>;
export declare const dexStaticAssets: typeof dexAssetsRoute;
/**
 * Dev-only SSE endpoint for triggering a client reload.
 *
 * Callers may pass `watchFiles` and `watchDirs` explicitly; omitted values
 * default to `.dex/generated/assets/*` relative to `process.cwd()`.
 */
export declare function dexDevReloadRouter(opts?: {
    watchFiles?: string[];
    watchDirs?: string[];
    enabled?: boolean;
}): Elysia<"", {
    decorator: {};
    store: {};
    derive: {};
    resolve: {};
}, {
    typebox: {};
    error: {};
}, {
    schema: {};
    standaloneSchema: {};
    macro: {};
    macroFn: {};
    parser: {};
    response: {};
}, {
    __dev: {
        reload: {
            get: {
                body: unknown;
                params: {};
                query: unknown;
                headers: unknown;
                response: {
                    200: AsyncGenerator<{
                        readonly retry: 250;
                    } | {
                        readonly event: "reload";
                        readonly data: "now";
                    }, "Not found" | undefined, unknown>;
                };
            };
        };
    };
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}>;
/**
 * SPA fallback that serves prerendered SSG pages, SSR/ISR/PPR routes, `/__dex/data`, or index HTML.
 */
export declare function dexSpaFallback(opts: {
    indexHtmlPath: string;
    ssgDir?: string;
    subdomains?: Record<string, string>;
    fonts?: DexFontsConfig;
    trustProxy?: boolean;
    allowedHosts?: string[];
    injectDevConsole?: boolean;
    resolveHead?: (ctx: {
        pathname: string;
        url: URL;
        hostname: string;
        request: Request;
    }) => Promise<DexHeadMeta | null> | DexHeadMeta | null;
    renderRoute?: (ctx: {
        pathname: string;
        url: URL;
        hostname: string;
        request: Request;
    }) => Promise<Response | null> | Response | null;
    loadRouteData?: (ctx: {
        pathname: string;
        url: URL;
        hostname: string;
        request: Request;
    }) => Promise<Response | null> | Response | null;
}): Elysia<"", {
    decorator: {};
    store: {};
    derive: {};
    resolve: {};
}, {
    typebox: {};
    error: {};
}, {
    schema: {};
    standaloneSchema: {};
    macro: {};
    macroFn: {};
    parser: {};
    response: {};
}, {
    "*": {
        get: {
            body: unknown;
            params: {
                "*": string;
            } & {};
            query: unknown;
            headers: unknown;
            response: {
                200: Response | "Forbidden" | Bun.BunFile | "Bad Path" | "Not Found" | "Method Not Allowed";
                422: {
                    type: "validation";
                    on: string;
                    summary?: string;
                    message?: string;
                    found?: unknown;
                    property?: string;
                    expected?: string;
                };
            };
        };
    };
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}>;
/**
 * Pretty request logger for Elysia apps.
 */
export declare function dexPrettyLogger(opts?: {
    ignore?: (pathname: string) => boolean;
    includeQuery?: boolean;
}): (app: Elysia) => Elysia<"", {
    decorator: {};
    store: {};
    derive: {};
    resolve: {};
}, {
    typebox: {};
    error: {};
}, {
    schema: {};
    standaloneSchema: {};
    macro: {};
    macroFn: {};
    parser: {};
    response: {};
}, {}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}>;
export * from './env';
export * from './port';
export * from './fonts';
export * from './render';
export * from './csrf';
export * from './compression';
export * from './dev-console';
export * from './logger';
