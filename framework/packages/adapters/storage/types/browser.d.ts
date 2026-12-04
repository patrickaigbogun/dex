export interface BrowserStorageConfig {
    area?: "local" | "session";
    prefix?: string;
    storage?: Storage;
}
export interface BrowserStorageSetOptions {
    ttlMs?: number;
}
export interface BrowserStorage {
    set<T = unknown>(key: string, value: T, opts?: BrowserStorageSetOptions): void;
    get<T = unknown>(key: string): T | null;
    has(key: string): boolean;
    delete(key: string): void;
    clear(): void;
    keys(): string[];
}
/**
 * Creates a typed browser Storage wrapper with JSON serialization,
 * optional TTL expiration, and key-prefix isolation.
 */
export declare function createBrowserStorage(cfg?: BrowserStorageConfig): BrowserStorage;
