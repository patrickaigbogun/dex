import { SQL } from 'bun';
import { Database } from 'bun:sqlite';
export type DexDbDriver = 'sqlite' | 'postgres' | 'mysql';
export interface DexDbClient {
    ping?: () => Promise<boolean> | boolean;
    close?: () => Promise<void> | void;
    getDrizzle?: () => Promise<unknown> | unknown;
    transaction?: <T>(fn: (tx: any) => Promise<T> | T) => Promise<T>;
    begin?: <T>(fn: (tx: any) => Promise<T> | T) => Promise<T>;
    query?: (...args: any[]) => any;
    [key: string]: any;
}
export interface DexSqlitePragmasConfig {
    journal_mode?: string | false;
    journalMode?: string | false;
    busy_timeout?: number | false;
    busyTimeout?: number | false;
    foreign_keys?: boolean | 'ON' | 'OFF' | 0 | 1;
    foreignKeys?: boolean | 'ON' | 'OFF' | 0 | 1;
    [pragma: string]: string | number | boolean | undefined;
}
export interface DexDbPoolConfig {
    max?: number;
    idleTimeout?: number;
    connectionTimeout?: number;
    maxLifetime?: number;
}
export interface DexDbConfig {
    driver?: DexDbDriver;
    url?: string | (() => string | undefined);
    schema?: Record<string, unknown> | string | string[];
    casing?: 'snake_case' | 'camelCase';
    sqlitePragmas?: false | DexSqlitePragmasConfig;
    pool?: DexDbPoolConfig;
    tls?: boolean | Bun.BunFile | Bun.TLSOptions;
    provider?: DexDbClient;
}
export interface DexDbAdapter {
    readonly driver: DexDbDriver;
    resolveUrl: () => string;
    getClient: () => DexDbClient | SQL | Database;
    getDrizzle: () => Promise<any>;
    transaction: <T>(fn: (tx: any) => Promise<T> | T) => Promise<T>;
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
