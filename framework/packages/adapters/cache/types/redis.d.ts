import { type RedisOptions } from "bun";
import type { DexCache } from "./types.ts";
export interface RedisCacheConfig {
    url?: string | (() => string | undefined);
    prefix?: string;
    options?: RedisOptions;
}
export declare function coalesceInFlight<T>(inFlight: Map<string, Promise<unknown>>, key: string, loader: () => Promise<T>): Promise<T>;
/**
 * Creates a Redis-backed DexCache using Bun's native RedisClient.
 * Connection and REDIS_URL resolution are deferred until the first cache call.
 */
export declare function createRedisCache(cfg?: RedisCacheConfig): DexCache;
