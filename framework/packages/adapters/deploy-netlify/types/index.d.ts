export type DexDeployPrepareOptions = {
    rootDir: string;
    force?: boolean;
};
export type DexDeployPrepareResult = {
    filesWritten: string[];
};
export type DexDeployAdapter = {
    readonly name: 'netlify';
    prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>;
};
/**
 * Create the opt-in Netlify deploy adapter (`@dex/deploy-netlify`).
 * Delegates Netlify static/SPA configuration generation to `@dex/dev`.
 */
export declare function createNetlifyAdapter(): DexDeployAdapter;
/** Default Netlify deploy adapter instance. */
export declare const netlifyAdapter: DexDeployAdapter;
