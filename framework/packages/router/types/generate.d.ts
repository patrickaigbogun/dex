type RouteSegment = {
    kind: 'static';
    value: string;
} | {
    kind: 'param';
    name: string;
} | {
    kind: 'catchAll';
    name: string;
};
export declare function parseSegment(seg: string): RouteSegment;
export declare function fileToRoute(relPosixNoExt: string): {
    path: string;
    segments: RouteSegment[];
};
export declare function getSegmentScore(seg: RouteSegment): number;
export declare function compareRouteSegments(a: RouteSegment[], b: RouteSegment[]): number;
export declare function sortRoutesByPrecedence<T extends {
    segments: RouteSegment[];
    path: string;
}>(routes: T[]): T[];
export declare function fileToLayoutName(relPosixNoExt: string): string;
/**
 * Detect whether a route module exports a `loader` binding using Bun's AST transpiler scanner.
 */
export declare function detectLoaderExport(src: string, filePath: string): boolean;
/**
 * Generate layout loader map from the layouts directory.
 */
export declare function generateLayouts(opts?: {
    layoutsDir?: string;
    outTs?: string;
    bypassConfigCache?: boolean;
}): Promise<void>;
/**
 * Generate file-system based routes from the pages directory.
 */
export declare function generateFsRoutes(opts?: {
    pagesDir?: string;
    outTs?: string;
    outJson?: string;
    cache?: boolean;
    cacheFile?: string;
    bypassConfigCache?: boolean;
}): Promise<void>;
export type WatchFsRoutesOptions = {
    pagesDir?: string;
    layoutsDir?: string;
    outRoutesTs?: string;
    outRoutesJson?: string;
    outLayoutsTs?: string;
    outTs?: string;
    outJson?: string;
    cache?: boolean;
    cacheFile?: string;
    signal?: AbortSignal;
};
/**
 * Watch pages/layouts and regenerate routes on change.
 */
export declare function watchAndGenerate(opts?: WatchFsRoutesOptions): Promise<{
    stop: () => void;
}>;
/**
 * Watch pages/layouts and regenerate routes on change.
 */
export declare const watchFsRoutes: typeof watchAndGenerate;
export {};
