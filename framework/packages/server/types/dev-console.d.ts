import { Elysia } from 'elysia';
export type DevConsoleLevel = 'log' | 'info' | 'warn' | 'error';
export interface DevConsolePayload {
    level?: DevConsoleLevel;
    args?: unknown[];
    url?: string;
}
/**
 * Dev-only Elysia plugin that forwards browser `console.*` and uncaught error reports
 * sent to `POST /__dev/console` into the server terminal.
 */
export declare function dexDevConsoleRouter(): Elysia<"", {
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
    response: {};
}> | Elysia<"", {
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
}, {
    __dev: {
        console: {
            post: {
                body: unknown;
                params: {};
                query: unknown;
                headers: unknown;
                response: {
                    200: Response | "Not found" | "Forbidden";
                };
            };
        };
    };
}, {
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
 * Inject a dev-only script into `<body>` that forwards browser console calls and
 * unhandled errors to `POST /__dev/console` via `navigator.sendBeacon`.
 */
export declare function injectDevConsoleScript(html: string): string;
export declare function injectDevConsoleScript(res: Response): Response;
