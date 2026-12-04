import { type DexCoreConfig } from './config';
/**
 * Compose the Elysia dev server for a Dex project with opt-in API and frontend mounting.
 */
export declare function createDevServer(rootDir?: string, opts?: {
    preloadedConfig?: DexCoreConfig;
    configError?: unknown;
}): Promise<any>;
/**
 * Create and start listening with the Dex dev server on an available port.
 */
export declare function startDevServer(rootDir?: string): Promise<any>;
