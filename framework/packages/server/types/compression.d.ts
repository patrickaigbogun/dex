import { Elysia } from 'elysia';
export interface DexCompressionOptions {
    threshold?: number;
    maxPayloadBytes?: number;
}
/**
 * Elysia response compression plugin supporting `zstd` and `gzip`
 * (streaming `Response` bodies via `CompressionStream` and buffered payloads via `Bun.zstdCompressSync`/`Bun.gzipSync`).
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
