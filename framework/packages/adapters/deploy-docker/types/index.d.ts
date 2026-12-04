export type DexDeployPrepareOptions = {
    rootDir: string;
    force?: boolean;
};
export type DexDeployPrepareResult = {
    filesWritten: string[];
};
export type DexDeployAdapter = {
    readonly name: 'docker';
    prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>;
};
/**
 * Create the opt-in Docker deploy adapter (`@dex/deploy-docker`).
 * Delegates container artifact generation to `@dex/dev`.
 */
export declare function createDockerAdapter(): DexDeployAdapter;
/** Default Docker deploy adapter instance. */
export declare const dockerAdapter: DexDeployAdapter;
