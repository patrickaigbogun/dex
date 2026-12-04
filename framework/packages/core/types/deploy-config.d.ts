export type DexDeployTarget = 'vercel' | 'docker' | 'cloudflare' | 'netlify' | 'railway' | 'render';
export type DexDeployEntry<T = Record<string, unknown>> = boolean | T;
export type DexDeployConfig = {
    vercel?: DexDeployEntry;
    docker?: DexDeployEntry;
    cloudflare?: DexDeployEntry;
    netlify?: DexDeployEntry;
    railway?: DexDeployEntry;
    render?: DexDeployEntry;
};
/** Define a Dex deploy configuration object with type safety. */
export declare function defineDeployConfig(cfg: DexDeployConfig): DexDeployConfig;
/**
 * Return the list of enabled deploy targets whose configured value is truthy
 * (`!== false && !== undefined && !== null`).
 */
export declare function getEnabledDeployTargets(cfg: DexDeployConfig): DexDeployTarget[];
/**
 * Load the project's deploy configuration from `config/deploy/index.{ts,js,mjs,json}`
 * inside `rootDir`. Returns `{}` if no deploy config file exists, and throws a descriptive
 * error if an existing config file cannot be loaded or does not export an object.
 */
export declare function loadDeployConfig(rootDir?: string): Promise<DexDeployConfig>;
