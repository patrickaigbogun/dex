export type DeployProvider = 'vercel' | 'netlify' | 'cloudflare' | 'railway' | 'render' | 'docker';
export type PrepareProviderResult = {
    filesWritten: string[];
    warnings: string[];
};
/**
 * Prepare deployment artifacts and configuration files for a target provider.
 */
export declare function dexPrepareProvider(opts: {
    rootDir: string;
    provider: DeployProvider;
}): Promise<PrepareProviderResult>;
