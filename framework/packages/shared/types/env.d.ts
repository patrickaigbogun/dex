/**
 * Lazily reads an environment variable from `Bun.env` (falling back to `process.env`).
 */
export declare function lazyEnv(key: string): string | undefined;
/**
 * Resolves a value provided directly as a string, via a getter function, or by
 * falling back to `lazyEnv(envKey)`.
 */
export declare function resolveValueOrEnv(value: string | (() => string | undefined) | undefined, envKey: string): string | undefined;
