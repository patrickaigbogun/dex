import { RedisClient, type RedisOptions } from "bun";
import type { DexCache } from "./types.ts";

export interface RedisCacheConfig {
  url?: string | (() => string | undefined);
  prefix?: string;
  options?: RedisOptions;
}

const UNDEFINED_SENTINEL = "\x00__dex_undefined__";

export function coalesceInFlight<T>(
  inFlight: Map<string, Promise<unknown>>,
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  const pending = inFlight.get(key);
  if (pending) {
    return pending as Promise<T>;
  }
  const task = Promise.resolve()
    .then(loader)
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, task);
  return task;
}

function parseCachedValue<T>(
  raw: string,
): { hit: true; value: T | null | undefined } | { hit: false } {
  if (raw === UNDEFINED_SENTINEL) {
    return { hit: true, value: undefined };
  }
  try {
    return { hit: true, value: JSON.parse(raw) as T };
  } catch {
    return { hit: false };
  }
}

/**
 * Creates a Redis-backed DexCache using Bun's native RedisClient.
 * Connection and REDIS_URL resolution are deferred until the first cache call.
 */
export function createRedisCache(cfg: RedisCacheConfig = {}): DexCache {
  const prefix = cfg.prefix ?? "";
  let client: RedisClient | null = null;
  let connectPromise: Promise<void> | null = null;
  const inFlight = new Map<string, Promise<unknown>>();

  const formatKey = (key: string) => `${prefix}${key}`;

  const getClient = async (): Promise<RedisClient> => {
    if (!client) {
      const explicitUrl = typeof cfg.url === "function" ? cfg.url() : cfg.url;
      const url =
        typeof explicitUrl === "string" && explicitUrl.trim().length > 0
          ? explicitUrl
          : Bun.env.REDIS_URL;
      if (!url) {
        throw new Error(
          "Missing Redis URL: set REDIS_URL or pass { url } to createCache()",
        );
      }
      client = new RedisClient(url, cfg.options);
    }
    const targetClient = client;
    if (!targetClient.connected) {
      if (!connectPromise) {
        const currentConnect = targetClient
          .connect()
          .catch((err) => {
            if (client === targetClient) {
              try {
                targetClient.close();
              } catch {
                // Ignore close failure on broken connection
              }
              client = null;
            }
            throw err;
          })
          .finally(() => {
            if (connectPromise === currentConnect) {
              connectPromise = null;
            }
          });
        connectPromise = currentConnect;
      }
      const pendingConnect = connectPromise;
      await pendingConnect;
      if (client !== targetClient || !client) {
        throw new Error("Redis cache connection was closed");
      }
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
      const parsed = parseCachedValue<T>(raw);
      if (!parsed.hit || parsed.value === undefined) {
        return null;
      }
      return parsed.value;
    },

    async set<T = unknown>(
      key: string,
      value: T,
      ttlSeconds?: number,
    ): Promise<void> {
      const redis = await getClient();
      const k = formatKey(key);
      const serialized =
        value === undefined ? UNDEFINED_SENTINEL : JSON.stringify(value);
      if (ttlSeconds !== undefined) {
        if (!Number.isFinite(ttlSeconds)) {
          throw new Error(`Invalid ttlSeconds: ${String(ttlSeconds)}`);
        }
        if (ttlSeconds <= 0) {
          await redis.del(k);
          return;
        }
        await redis.set(k, serialized, "EX", Math.ceil(ttlSeconds));
        return;
      }
      await redis.set(k, serialized);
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
      const k = formatKey(key);
      return await coalesceInFlight(inFlight, k, async () => {
        const redis = await getClient();
        const raw = await redis.get(k);
        if (raw !== null) {
          const parsed = parseCachedValue<T>(raw);
          if (parsed.hit) {
            return parsed.value as T;
          }
        }
        const computed = await fn();
        await cache.set(key, computed, ttlSeconds);
        return computed;
      });
    },

    async ping(): Promise<string> {
      const redis = await getClient();
      return await redis.ping();
    },

    async close(): Promise<void> {
      const activeClient = client;
      const activeConnect = connectPromise;
      client = null;
      connectPromise = null;
      if (activeConnect) {
        try {
          await activeConnect;
        } catch {
          // Ignore connect error during close
        }
      }
      if (activeClient) {
        activeClient.close();
      }
    },
  };

  return cache;
}
