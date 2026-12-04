import { SQL } from 'bun';
import { Database } from 'bun:sqlite';
export type DexDbDriver = 'sqlite' | 'postgres' | 'mysql';
export interface DexDbClient {
    ping?: () => Promise<boolean> | boolean;
    close?: () => Promise<void> | void;
    getDrizzle?: () => Promise<unknown> | unknown;
    query?: (...args: any[]) => any;
    [key: string]: any;
}
export interface DexDbConfig {
    driver?: DexDbDriver;
    url?: string | (() => string | undefined);
    schema?: Record<string, unknown> | string | string[];
    casing?: 'snake_case' | 'camelCase';
    provider?: DexDbClient;
}
export interface DexDbAdapter {
    readonly driver: DexDbDriver;
    resolveUrl: () => string;
    getClient: () => DexDbClient | SQL | Database;
    getDrizzle: () => Promise<any>;
    ping: () => Promise<boolean>;
    close: () => Promise<void>;
}
export interface DexDrizzleConfigInput {
    driver?: DexDbDriver;
    url?: string | (() => string | undefined);
    schema?: string | string[] | Record<string, unknown>;
    out?: string;
}
export interface DexDrizzleConfig {
    schema: string | string[];
    out: string;
    dialect: 'sqlite' | 'postgresql' | 'mysql';
    dbCredentials: {
        url: string;
    };
}
/**
 * Lazily resolves the database connection URL from `cfg.url` (string or getter)
 * or `Bun.env.DATABASE_URL`. Throws a clear error when missing.
 */
export declare function resolveDbUrl(cfg?: Pick<DexDbConfig, 'url'>): string;
/**
 * Creates a lazy database adapter backed by `bun:sqlite` (for SQLite) or Bun's native
 * `SQL` client (for Postgres/MySQL), or a custom `provider`.
 * Never reads environment variables or opens connections at import/creation time.
 */
export declare function createDbAdapter(cfg?: DexDbConfig): DexDbAdapter;
/**
 * Returns a standard `drizzle-kit` configuration object with lazy URL resolution.
 */
export declare function createDrizzleConfig(cfg?: DexDrizzleConfigInput): DexDrizzleConfig;
