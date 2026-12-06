import React from 'react';
import { type DexFontsConfig } from './fonts';
export type DexRenderStrategy = 'spa' | 'ssg' | 'ssr' | 'isr' | 'ppr';
export interface DexHeadMeta {
    title?: string | null;
    description?: string | null;
    ogTitle?: string | null;
    ogDescription?: string | null;
    ogImage?: string | null;
    ogVideo?: string | null;
    ogType?: string | null;
    url?: string | null;
    twitterCard?: 'summary' | 'summary_large_image' | 'player' | null;
}
/**
 * Inject head title, description, Open Graph, and Twitter metadata into HTML before </head>.
 */
export declare function injectHeadMeta(html: string, meta: DexHeadMeta): string;
/**
 * Serialize data to JSON safely for embedding inside an HTML `<script>` element.
 */
export declare function escapeJsonForScript(data: unknown): string;
/**
 * In-memory Incremental Static Regeneration (ISR) cache with stale-while-revalidate
 * tracking, single-flight background and cold-miss deduplication, and LRU + byte-size eviction.
 */
export declare class IsrCache {
    private entries;
    private inFlight;
    private missInFlight;
    private versions;
    private globalVersion;
    private totalBytes;
    private readonly maxEntries;
    private readonly maxBytes;
    private readonly maxVersions;
    constructor(opts?: {
        maxEntries?: number;
        maxBytes?: number;
    });
    private bumpVersion;
    private pruneVersions;
    get(key: string): {
        html: string;
        status: 'HIT' | 'STALE';
    } | null;
    set(key: string, html: string, revalidateSec: number): void;
    revalidatePath(pathname: string): void;
    clear(): void;
    getOrRender(key: string, fn: () => Promise<{
        html: string;
        revalidateSec: number;
    }>): Promise<{
        html: string;
        revalidateSec: number;
    }>;
    revalidateInBackground(key: string, fn: () => Promise<{
        html: string;
        revalidateSec: number;
    }>): Promise<void>;
}
export type DexRendererOptions = {
    routes: any[];
    layouts?: Record<string, () => Promise<any>>;
    GlobalLayout?: React.ComponentType<{
        children: React.ReactNode;
    }>;
    indexHtmlPath: string;
    pprDir?: string;
    defaultStrategy?: DexRenderStrategy;
    defaultRevalidate?: number;
    fonts?: DexFontsConfig;
    isrCache?: IsrCache;
    isrCacheQueryParams?: string[];
    loaderTimeoutMs?: number;
    LoaderDataContext?: React.Context<any>;
};
export type DexRenderRouteContext = {
    pathname: string;
    url: URL;
    hostname?: string;
    request: Request;
};
/**
 * Create a server-side renderer supporting SSR, ISR, PPR, and `/__dex/data` loading.
 */
export declare function createDexRenderer(opts: DexRendererOptions): {
    renderRoute: (ctx: DexRenderRouteContext) => Promise<Response | null>;
    loadRouteData: (ctx: DexRenderRouteContext) => Promise<Response>;
    isrCache: IsrCache;
};
