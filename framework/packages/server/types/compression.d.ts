import { Elysia } from 'elysia';
export interface DexCompressionOptions {
    threshold?: number;
}
/**
 * Elysia response compression plugin supporting `zstd` (via `Bun.zstdCompressSync`)
 * and `gzip` (via `Bun.gzipSync`).
 */
export declare function dexCompression(opts?: DexCompressionOptions): Elysia<"", {
    decorator: {};
    store: {};
    derive: {};
    resolve: {};
}, {
    typebox: {};
    error: {};
}, {
    schema: {};
    standaloneSchema: {};
    macro: {};
    macroFn: {};
    parser: {};
    response: {
        200: Response;
    };
}, {}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}>;
