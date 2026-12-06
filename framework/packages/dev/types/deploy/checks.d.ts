export type UnsupportedStaticPage = {
    file: string;
    strategy: string;
};
export type UnsupportedStaticRoutesResult = {
    defaultStrategy: string | undefined;
    pages: UnsupportedStaticPage[];
    hasApiRoutes: boolean;
};
export type FrontendBunUsage = {
    file: string;
    reason: string;
};
/**
 * Scan project configuration and pages for SSR/ISR/PPR render strategies and API routes
 * that static-only providers (Cloudflare Workers/Assets, Netlify) cannot execute.
 */
export declare function scanUnsupportedStaticRoutes(rootDir: string, projectCfg: any): Promise<UnsupportedStaticRoutesResult>;
/**
 * Scan client code under `web/` (plus configured `pagesDir`/`layoutsDir` outside `web/`,
 * excluding `web/public/` and stripped `loader()` exports inside `pagesDir`)
 * for `bun:` imports or `Bun.*` runtime API usage that cannot execute in browser bundles.
 */
export declare function scanFrontendBunUsage(rootDir: string, projectCfg: any): Promise<FrontendBunUsage[]>;
