export type DexDeployPrepareOptions = {
    rootDir: string;
    force?: boolean;
};
export type DexDeployPrepareResult = {
    filesWritten: string[];
};
export type DexDeployAdapter = {
    readonly name: 'render';
    prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>;
};
/**
 * Create the opt-in Render deploy adapter (`@dex/deploy-render`).
 * Delegates Render blueprint and Dockerfile configuration generation to `@dex/dev`.
 */
export declare function createRenderAdapter(): DexDeployAdapter;
/** Default Render deploy adapter instance. */
export declare const renderAdapter: DexDeployAdapter;
