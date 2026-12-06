import type React from 'react';
export type MountAppOptions = {
    routes: any[];
    layouts?: any;
    GlobalLayout?: React.ComponentType<{
        children: React.ReactNode;
    }> | any;
    Loading?: React.ComponentType<any> | any;
    ErrorComponent?: React.ComponentType<{
        error: unknown;
        reset?: () => void;
    }> | any;
    NotFound?: React.ComponentType<any> | any;
    subdomains?: Record<string, string>;
    rootId?: string;
    /** Override automatic SSG hydration detection (defaults to `el.children.length > 0`). */
    hydrate?: boolean;
};
/**
 * Mount a Dex client application into the DOM using `<FileRouter />`.
 * Automatically hydrates prerendered SSG/SSR markup when hydration markers or non-comment content are present.
 */
export declare function mountApp(opts: MountAppOptions): void;
