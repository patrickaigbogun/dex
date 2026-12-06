import { dexBuildVercel, type VercelBuildOptions, type VercelBuildOutputConfig } from '@dex/dev';
export { dexBuildVercel, type VercelBuildOptions, type VercelBuildOutputConfig };
export type DexDeployPrepareOptions = {
    rootDir: string;
    force?: boolean;
    outDir?: string;
    defineArgs?: string[];
};
export type DexDeployPrepareResult = {
    filesWritten: string[];
    outputDir?: string;
    config?: VercelBuildOutputConfig;
    warnings?: string[];
};
export type DexDeployAdapter = {
    readonly name: 'vercel';
    prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>;
};
export type VercelAdapterOptions = {
    outDir?: string;
    defineArgs?: string[];
};
/**
 * Create the opt-in Vercel deploy adapter (`@dex/deploy-vercel`).
 * Delegates Vercel Build Output API v3 generation to `@dex/dev`.
 */
export declare function createVercelAdapter(defaults?: VercelAdapterOptions): DexDeployAdapter;
/** Default Vercel deploy adapter instance. */
export declare const vercelAdapter: DexDeployAdapter;
