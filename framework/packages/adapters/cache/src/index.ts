import {
  coalesceInFlight,
  createRedisCache,
  type RedisCacheConfig,
} from "./redis.ts";
import type { DexCache } from "./types.ts";

export { createRedisCache, type RedisCacheConfig } from "./redis.ts";
export type { DexCache } from "./types.ts";

export type CustomCacheProvider = Omit<DexCache, "remember"> & {
  remember?: DexCache["remember"];
};

export type CacheAdapterConfig =
  | ({ driver?: "redis" } & RedisCacheConfig)
  | { provider: CustomCacheProvider };

function wrapCustomProvider(provider: CustomCacheProvider): DexCache {
  if (typeof provider.remember === "function") {
    return provider as DexCache;
  }
  const inFlight = new Map<string, Promise<unknown>>();
  return {
    get: (key) => provider.get(key),
    set: (key, value, ttlSeconds) => provider.set(key, value, ttlSeconds),
    del: (key) => provider.del(key),
    has: (key) => provider.has(key),
    ping: provider.ping ? () => provider.ping!() : undefined,
    close: provider.close ? () => provider.close!() : undefined,
    async remember<T>(
      key: string,
      ttlSeconds: number,
      fn: () => Promise<T> | T,
    ): Promise<T> {
      return await coalesceInFlight(inFlight, key, async () => {
        const existing = await provider.get<T>(key);
        if (existing !== null && existing !== undefined) {
          return existing;
        }
        if (await provider.has(key)) {
          const recheck = await provider.get<T>(key);
          if (recheck !== null && recheck !== undefined) {
            return recheck;
          }
          if (await provider.has(key)) {
            return recheck as T;
          }
        }
        const computed = await fn();
        await provider.set(key, computed, ttlSeconds);
        return computed;
      });
    },
  };
}

/**
 * Creates a DexCache adapter using Bun's native RedisClient or a custom provider.
 */
export function createCache(cfg: CacheAdapterConfig = {}): DexCache {
  if ("provider" in cfg) {
    return wrapCustomProvider(cfg.provider);
  }
  return createRedisCache(cfg);
}
