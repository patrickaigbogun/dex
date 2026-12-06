export declare function isPortAvailable(port: number): Promise<boolean>;
export declare function findAvailablePort(startPort: number, maxAttempts?: number): Promise<number>;
/**
 * Bind `app.listen()` directly starting at `basePort`, incrementing on `EADDRINUSE`
 * without a separate probe socket (eliminating TOCTOU races and sleep delays).
 */
export declare function listenOnAvailablePort<T extends {
    listen: (options: {
        port: number;
        reusePort?: boolean;
    }) => unknown;
    server?: {
        port?: number;
    } | null;
}>(app: T, basePort: number, maxAttempts?: number): number;
export interface GracefulShutdownOptions {
    timeoutMs?: number;
    exit?: boolean;
}
/**
 * Register `SIGINT` and `SIGTERM` handlers that gracefully stop the Elysia app
 * (draining active requests with a timeout before forcing close) and detach themselves once stopped.
 */
export declare function registerGracefulShutdown(app: {
    stop: (closeActiveConnections?: boolean) => Promise<unknown>;
    onStop?: (callback: () => unknown) => unknown;
    server?: unknown;
}, opts?: GracefulShutdownOptions): () => void;
