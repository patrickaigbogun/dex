export type DexDeployPrepareOptions = {
    rootDir: string;
    force?: boolean;
};
export type DexDeployPrepareResult = {
    filesWritten: string[];
};
export type DexDeployAdapter = {
    readonly name: 'cloudflare';
    prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>;
};
/**
 * Create the opt-in Cloudflare Workers/Assets deploy adapter (`@dex/deploy-cloudflare`).
 * Delegates Cloudflare static/SPA configuration generation to `@dex/dev`.
 */
export declare function createCloudflareAdapter(): DexDeployAdapter;
/** Default Cloudflare deploy adapter instance. */
export declare const cloudflareAdapter: DexDeployAdapter;
