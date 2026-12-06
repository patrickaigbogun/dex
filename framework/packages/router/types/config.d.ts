import type { RenderStrategy } from './types';
export type DexConfig = {
    mode?: string;
    port?: number;
    renderStrategy?: RenderStrategy;
    subdomains?: Record<string, string>;
    fonts?: Record<string, any>;
    pagesDir?: string;
    layoutsDir?: string;
    outRoutesTs?: string;
    outRoutesJson?: string;
    outLayoutsTs?: string;
    apiSpec?: string;
    apiUrl?: string;
    outApiTs?: string;
    apiPrefix?: string;
};
export type LoadDexConfigOptions = {
    bypassCache?: boolean;
};
export declare function loadDexConfig(startDir?: string, options?: LoadDexConfigOptions): Promise<{
    config: DexConfig;
    root: string;
}>;
export declare const DEFAULT_PATHS: {
    readonly pagesDir: "web/pages";
    readonly layoutsDir: "web/layouts";
    readonly outRoutesTs: ".dex/generated/routes.ts";
    readonly outRoutesJson: ".dex/generated/manifest.json";
    readonly outLayoutsTs: ".dex/generated/layouts.ts";
    readonly outApiTs: ".dex/generated/api.ts";
    readonly apiPrefix: "/api";
};
export declare function resolveFromRoot(root: string, input: string): string;
