/**
 * Parsed segment from a file-based route.
 */
export type RouteSegment = {
    kind: 'static';
    value: string;
} | {
    kind: 'param';
    name: string;
} | {
    kind: 'catchAll';
    name: string;
};
/**
 * Params extracted from a matched route.
 */
export type Params = Record<string, string | string[]>;
/**
 * Optional page metadata applied by the router at runtime.
 */
export type Metadata = {
    title?: string;
    description?: string;
    renderStrategy?: RenderStrategy;
    /** ISR revalidation window in seconds. */
    revalidate?: number;
    ogTitle?: string;
    ogDescription?: string;
    ogImage?: string;
    ogVideo?: string;
    ogType?: string;
    url?: string;
    twitterCard?: 'summary' | 'summary_large_image' | 'player';
};
/**
 * Rendering strategy for a route/app.
 *
 * - `spa`: Client-only rendering in the browser with no server prerendering.
 * - `ssg`: Static site generation pre-rendered once at build time.
 * - `ssr`: Server-side rendering on every incoming request.
 * - `isr`: Incremental static regeneration with cached HTML revalidated in the background after `revalidate` seconds.
 * - `ppr`: Partial prerendering combining a static shell with streamed dynamic content.
 */
export type RenderStrategy = 'spa' | 'ssg' | 'ssr' | 'isr' | 'ppr';
/**
 * Layout identifier mapped from file names.
 */
export type LayoutName = string;
/**
 * Static or dynamic layout selection for a page module.
 *
 * @example
 * ```ts
 * export const layout: LayoutSelector = 'global'
 * // or
 * export const layout: LayoutSelector = () => (isAdmin ? 'admin' : 'global')
 * ```
 */
export type LayoutSelector = LayoutName | (() => LayoutName);
/**
 * Dynamic layout module shape used by the client runtime.
 *
 * @example
 * ```ts
 * export default function DashboardLayout({ children }: { children: any }) {
 *   return <div className="layout">{children}</div>
 * }
 * ```
 */
export type LayoutModule = {
    default: (props: {
        children: any;
    }) => any;
};
/**
 * Navigation options for programmatic navigation.
 */
export type NavigateOptions = {
    /** If true, replaces the current history entry instead of pushing a new one. */
    replace?: boolean;
    /** Scroll to top (or #hash) after navigation completes. Defaults to `true`. */
    scroll?: boolean;
    /** Allow cross-origin full-page redirects. Defaults to `false`. */
    external?: boolean;
};
/**
 * Prefetch behavior strategy for links.
 * - `intent`: prefetch on hover (debounced) or focus (default)
 * - `render`: prefetch immediately when link renders
 * - `none` / `false`: disable prefetching
 */
export type PrefetchStrategy = 'intent' | 'render' | 'none' | boolean;
/**
 * Runtime context exposed to hooks like `useParams`, `useLocation`, and `useQuery`.
 */
export type RouteContext = {
    pathname: string;
    search: string;
    hash: string;
    params: Params;
    query: URLSearchParams;
    isNavigating: boolean;
};
/**
 * Server-side data loader execution context passed to `PageModule.loader`.
 */
export type LoaderContext = {
    params: Params;
    query: URLSearchParams;
    request: Request;
    url: URL;
    cookies?: Bun.CookieMap;
};
/**
 * Page module contract used by the file router.
 */
export type PageModule = {
    default: (props: any) => any;
    metadata?: Metadata;
    layout?: LayoutSelector;
    loader?: (ctx: LoaderContext) => Promise<any> | any;
};
/**
 * Generated route record used by the client router.
 */
export type Route = {
    file: string;
    path: string;
    segments: RouteSegment[];
    hasLoader?: boolean;
    importPage: () => Promise<PageModule>;
};
