export type ElysiaAppLike = {
    handle: (req: Request) => Response | Promise<Response>;
};
export type GeneratePieFromElysiaOptions = {
    /** Path where Elysia exposes its OpenAPI JSON spec (default: '/openapi/json') */
    openapiPath?: string;
    /** Output TypeScript file path for the generated Pie client */
    outFile: string;
    /** Optional exported client alias name */
    clientName?: string;
    /** Prefix to strip from route property tree (default: '/api') */
    prefix?: string;
    /** Default API base URL to embed in generated client helper */
    defaultBaseUrl?: string;
    /** Root directory for path resolution */
    root?: string;
};
/**
 * Fetch an OpenAPI JSON specification directly from an in-memory Elysia app
 * via `app.handle()` and generate a typed `@dex/pie` client file.
 */
export declare function generatePieFromElysia(app: ElysiaAppLike, opts: GeneratePieFromElysiaOptions): Promise<string>;
