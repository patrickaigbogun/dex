import { RedisClient, type RedisOptions } from "bun";
import type { DexCache } from "./types.ts";

export interface RedisCacheConfig {
  url?: string;
  prefix?: string;
  options?: RedisOptions;
}

/**
 * Creates a Redis-backed DexCache using Bun's native RedisClient.
 * Connection and REDIS_URL resolution are deferred until the first cache call.
 */
export function createRedisCache(cfg: RedisCacheConfig = {}): DexCache {
  const prefix = cfg.prefix ?? "";
  let client: RedisClient | null = null;
  let connectPromise: Promise<void> | null = null;

  const formatKey = (key: string) => `${prefix}${key}`;

  const getClient = async (): Promise<RedisClient> => {
    if (!client) {
      const url = cfg.url ?? Bun.env.REDIS_URL;
      if (!url) {
        throw new Error(
          "Missing Redis URL: set REDIS_URL or pass { url } to createCache()",
        );
      }
      client = new RedisClient(url, cfg.options);
    }
    if (!client.connected) {
      if (!connectPromise) {
        connectPromise = client.connect().finally(() => {
          connectPromise = null;
        });
      }
      await connectPromise;
    }
    return client;
  };

  const cache: DexCache = {
    async get<T = unknown>(key: string): Promise<T | null> {
      const redis = await getClient();
      const raw = await redis.get(formatKey(key));
      if (raw === null) {
        return null;
      }
      return JSON.parse(raw) as T;
    },

    async set<T = unknown>(
      key: string,
      value: T,
      ttlSeconds?: number,
    ): Promise<void> {
      const redis = await getClient();
      const k = formatKey(key);
      if (ttlSeconds !== undefined) {
        if (ttlSeconds <= 0) {
          await redis.del(k);
          return;
        }
        await redis.set(k, JSON.stringify(value), "EX", Math.ceil(ttlSeconds));
        return;
      }
      await redis.set(k, JSON.stringify(value));
    },

    async del(key: string): Promise<void> {
      const redis = await getClient();
      await redis.del(formatKey(key));
    },

    async has(key: string): Promise<boolean> {
      const redis = await getClient();
      return await redis.exists(formatKey(key));
    },

    async remember<T>(
      key: string,
      ttlSeconds: number,
      fn: () => Promise<T> | T,
    ): Promise<T> {
      const existing = await cache.get<T>(key);
      if (existing !== null) {
        return existing;
      }
      const computed = await fn();
      await cache.set(key, computed, ttlSeconds);
      return computed;
    },

    close(): void {
      if (client) {
        client.close();
        client = null;
      }
    },
  };

  return cache;
}
