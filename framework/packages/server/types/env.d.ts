export type DexPublicEnvOptions = {
    rootDir?: string;
    envFile?: string;
};
/**
 * Reads environment variables from `Bun.env` (plus an optional `.env` file for
 * keys not already defined in `Bun.env`), filtering for those safe for client-side
 * injection (`NEXT_PUBLIC_`, `PUBLIC_`, or `VITE_`).
 * Returns a define map compatible with `Bun.build({ define })`.
 */
export declare function getPublicEnvDefineMap(opts?: string | DexPublicEnvOptions): Record<string, string>;
/**
 * Reads environment variables from `.env` and `Bun.env`, filtering for those
 * safe for client-side injection (prefixed with NEXT_PUBLIC_, PUBLIC_, or VITE_).
 * Returns an array of `--define` arguments for Bun build/spawn.
 */
export declare function getPublicEnvDefines(opts?: string | DexPublicEnvOptions): string[];
