import { Elysia } from 'elysia';
export type DexLogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface DexLoggerOptions {
    level?: DexLogLevel;
    format?: 'pretty' | 'json';
    file?: boolean;
    dir?: string;
    filename?: string;
    maxSizeBytes?: number;
    maxFiles?: number;
    stdout?: boolean;
    bindings?: Record<string, unknown>;
}
export interface DexLogger {
    debug(msg: string, meta?: Record<string, unknown>): void;
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
    error(msg: string, meta?: Record<string, unknown> | Error): void;
    child(bindings: Record<string, unknown>): DexLogger;
    flush(): Promise<void> | void;
    close(): Promise<void> | void;
}
export interface DexLoggerPluginOptions {
    logger?: DexLogger;
    ignore?: (path: string) => boolean;
    trustProxy?: boolean;
}
/**
 * Create a structured Dex logger with optional lazy-created rotating NDJSON file output.
 */
export declare function createLogger(opts?: DexLoggerOptions): DexLogger;
/**
 * Set or reset the active logger backing the exported `logger` singleton.
 * Passing `null` restores the default stdout/stderr logger.
 */
export declare function setDefaultLogger(next: DexLogger | null): void;
/**
 * Default Dex logger singleton (delegates dynamically to the active server logger when configured).
 */
export declare const logger: DexLogger;
/**
 * Global Elysia observability plugin that assigns/propagates `x-request-id`,
 * derives `requestId` and `log` (`logger.child({ requestId })`), and logs
 * completed requests and errors.
 */
export declare function dexLoggerPlugin(opts?: DexLoggerPluginOptions): Elysia<"", {
    decorator: {};
    store: {};
    derive: {
        readonly requestId: string;
        readonly log: DexLogger;
    };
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
    response: {};
}>;
/**
 * Intercept `console.debug`, `console.log`, `console.info`, `console.warn`, and `console.error`
 * and record calls into `log` with a re-entrancy guard. Returns a `restore()` function.
 */
export declare function installConsoleCapture(log: DexLogger): () => void;
/**
 * Wrap `globalThis.fetch` to log outgoing HTTP method, sanitized URL
 * (`origin + pathname`, stripping query parameters and secrets), status,
 * duration, and errors. Returns a `restore()` function.
 */
export declare function installFetchLogging(log: DexLogger): () => void;
