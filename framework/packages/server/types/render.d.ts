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
 * tracking, single-flight background revalidation deduplication, and LRU eviction.
 */
export declare class IsrCache {
    private entries;
    private inFlight;
    private versions;
    private globalVersion;
    private readonly maxEntries;
    constructor(opts?: {
        maxEntries?: number;
    });
    get(key: string): {
        html: string;
        status: 'HIT' | 'STALE';
    } | null;
    set(key: string, html: string, revalidateSec: number): void;
    revalidatePath(pathname: string): void;
    clear(): void;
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
    LoaderDataContext?: React.Context<any>;
};
export type DexRenderRouteContext = {
    pathname: string;
    url: URL;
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
