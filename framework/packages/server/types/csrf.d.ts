import { Elysia } from 'elysia';
export interface DexCsrfOptions {
    secret?: string;
    cookieName?: string;
    headerName?: string;
    ignorePaths?: string[];
    trustProxy?: boolean;
}
/**
 * Elysia CSRF protection plugin backed by `Bun.CSRF`.
 */
export declare function dexCsrf(opts?: DexCsrfOptions): Elysia<"", {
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
    response: {};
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
    response: {
        200: "Invalid CSRF token";
    };
}>;
