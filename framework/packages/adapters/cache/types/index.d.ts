import { type RedisCacheConfig } from "./redis.ts";
import type { DexCache } from "./types.ts";
export { createRedisCache, type RedisCacheConfig } from "./redis.ts";
export type { DexCache } from "./types.ts";
export type CustomCacheProvider = Omit<DexCache, "remember"> & {
    remember?: DexCache["remember"];
};
export type CacheAdapterConfig = ({
    driver?: "redis";
} & RedisCacheConfig) | {
    provider: CustomCacheProvider;
};
/**
 * Creates a DexCache adapter using Bun's native RedisClient or a custom provider.
 */
export declare function createCache(cfg?: CacheAdapterConfig): DexCache;
