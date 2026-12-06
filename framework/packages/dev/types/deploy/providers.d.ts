import { type VercelBuildOutputConfig } from './vercel';
export type DeployProvider = 'vercel' | 'netlify' | 'cloudflare' | 'railway' | 'render' | 'docker';
export type PrepareProviderOptions = {
    rootDir: string;
    provider: DeployProvider;
    silentWarnings?: boolean;
    outDir?: string;
    defineArgs?: string[];
};
export type PrepareProviderResult = {
    filesWritten: string[];
    warnings: string[];
    outputDir?: string;
    config?: VercelBuildOutputConfig;
};
/**
 * Collect frontend Bun usage warnings for client files under `web/` and configured pages/layouts dirs.
 */
export declare function collectFrontendBunWarnings(rootDir: string, projectCfg?: Record<string, any>): Promise<string[]>;
/**
 * Collect Vercel deployment warnings (ephemeral logs warning + frontend Bun usage warnings).
 */
export declare function collectVercelWarnings(rootDir: string, projectCfg?: Record<string, any>): Promise<string[]>;
/**
 * Prepare deployment artifacts and configuration files for a target provider.
 */
export declare function dexPrepareProvider(opts: PrepareProviderOptions): Promise<PrepareProviderResult>;
