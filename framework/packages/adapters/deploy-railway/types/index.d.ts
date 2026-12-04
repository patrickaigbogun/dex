export type DexDeployPrepareOptions = {
    rootDir: string;
    force?: boolean;
};
export type DexDeployPrepareResult = {
    filesWritten: string[];
};
export type DexDeployAdapter = {
    readonly name: 'railway';
    prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>;
};
/**
 * Create the opt-in Railway deploy adapter (`@dex/deploy-railway`).
 * Delegates Railway and Dockerfile configuration generation to `@dex/dev`.
 */
export declare function createRailwayAdapter(): DexDeployAdapter;
/** Default Railway deploy adapter instance. */
export declare const railwayAdapter: DexDeployAdapter;
