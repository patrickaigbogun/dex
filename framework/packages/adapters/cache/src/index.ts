import { createRedisCache, type RedisCacheConfig } from "./redis.ts";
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
    close: provider.close ? () => provider.close!() : undefined,
    async remember<T>(
      key: string,
      ttlSeconds: number,
      fn: () => Promise<T> | T,
    ): Promise<T> {
      const pending = inFlight.get(key);
      if (pending) {
        return (await pending) as T;
      }
      const task = (async (): Promise<T> => {
        const existing = await provider.get<T>(key);
        if (existing !== null || (await provider.has(key))) {
          return existing as T;
        }
        const computed = await fn();
        await provider.set(key, computed, ttlSeconds);
        return computed;
      })().finally(() => {
        inFlight.delete(key);
      });
      inFlight.set(key, task);
      return await task;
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
