export type DexAdapterEntry<T = Record<string, unknown>> = boolean | T;
export type DexAdaptersConfig = {
    db?: DexAdapterEntry<{
        driver?: 'sqlite' | 'postgres' | 'mysql';
        url?: string | (() => string | undefined);
        schema?: string;
    }>;
    auth?: DexAdapterEntry<{
        provider?: 'better-auth' | string;
        basePath?: string;
        secret?: string | (() => string | undefined);
    }>;
    storage?: DexAdapterEntry<{
        driver?: 's3' | 'fs';
        bucket?: string;
        endpoint?: string;
        rootDir?: string;
    }>;
    mail?: DexAdapterEntry<{
        transport?: 'smtp' | 'http';
        host?: string;
        url?: string;
    }>;
    cache?: DexAdapterEntry<{
        driver?: 'redis' | string;
        url?: string | (() => string | undefined);
    }>;
    queue?: DexAdapterEntry<{
        driver?: 'bullmq' | string;
        url?: string | (() => string | undefined);
    }>;
};
/** Define a Dex adapters configuration object with type safety. */
export declare function defineAdaptersConfig(cfg: DexAdaptersConfig): DexAdaptersConfig;
/**
 * Return the list of enabled adapter names whose configured value is truthy
 * (`!== false && !== undefined && !== null`).
 */
export declare function getEnabledAdapters(cfg: DexAdaptersConfig): string[];
/**
 * Load the project's adapter configuration from `config/adapters/index.{ts,js,mjs,json}`
 * inside `rootDir`. Returns `{}` if no adapter config file exists, and throws a descriptive
 * error if an existing config file cannot be loaded or does not export an object.
 */
export declare function loadAdaptersConfig(rootDir?: string): Promise<DexAdaptersConfig>;
