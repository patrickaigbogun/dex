import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createCache, type CustomCacheProvider, type DexCache } from "../src/index.ts";

function parseRespCommand(buf: string): { args: string[]; rest: string } | null {
  if (!buf.startsWith("*")) return null;
  const firstCr = buf.indexOf("\r\n");
  if (firstCr === -1) return null;
  const count = Number(buf.slice(1, firstCr));
  let pos = firstCr + 2;
  const args: string[] = [];

  for (let i = 0; i < count; i++) {
    if (buf[pos] !== "$") return null;
    const lenCr = buf.indexOf("\r\n", pos);
    if (lenCr === -1) return null;
    const len = Number(buf.slice(pos + 1, lenCr));
    pos = lenCr + 2;
    if (buf.length < pos + len + 2) return null;
    args.push(buf.slice(pos, pos + len));
    pos += len + 2;
  }
  return { args, rest: buf.slice(pos) };
}

function startMockRespServer(opts?: {
  onHello?: (respond: () => void) => void;
}) {
  const store = new Map<string, string>();
  const expiries = new Map<string, number>();
  const recordedCommands: string[][] = [];
  let connections = 0;

  const purgeIfExpired = (key: string) => {
    const exp = expiries.get(key);
    if (exp !== undefined && Date.now() >= exp) {
      expiries.delete(key);
      store.delete(key);
    }
  };

  const server = Bun.listen<{ buf: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        connections++;
        socket.data = { buf: "" };
      },
      data(socket, chunk) {
        socket.data.buf += Buffer.from(chunk).toString("utf8");
        while (true) {
          const parsed = parseRespCommand(socket.data.buf);
          if (!parsed) break;
          socket.data.buf = parsed.rest;
          const args = parsed.args;
          recordedCommands.push(args);
          const cmd = (args[0] ?? "").toUpperCase();

          if (cmd === "HELLO") {
            if (opts?.onHello) {
              opts.onHello(() => {
                socket.write("%0\r\n");
              });
            } else {
              socket.write("%0\r\n");
            }
          } else if (cmd === "PING") {
            socket.write("+PONG\r\n");
          } else if (cmd === "CLIENT" || cmd === "QUIT") {
            socket.write("+OK\r\n");
          } else if (cmd === "SET") {
            const key = args[1]!;
            store.set(key, args[2]!);
            if (args[3]?.toUpperCase() === "EX" && args[4] !== undefined) {
              const ttlSec = Number(args[4]);
              expiries.set(key, Date.now() + ttlSec * 1000);
            } else {
              expiries.delete(key);
            }
            socket.write("+OK\r\n");
          } else if (cmd === "GET") {
            const key = args[1]!;
            purgeIfExpired(key);
            const val = store.get(key);
            if (val === undefined) {
              socket.write("$-1\r\n");
            } else {
              socket.write(`$${Buffer.byteLength(val)}\r\n${val}\r\n`);
            }
          } else if (cmd === "EXISTS") {
            const key = args[1]!;
            purgeIfExpired(key);
            socket.write(`:${store.has(key) ? 1 : 0}\r\n`);
          } else if (cmd === "DEL") {
            const key = args[1]!;
            expiries.delete(key);
            const existed = store.delete(key);
            socket.write(`:${existed ? 1 : 0}\r\n`);
          } else {
            socket.write("-ERR unsupported\r\n");
          }
        }
      },
    },
  });

  return {
    port: server.port,
    store,
    expiries,
    recordedCommands,
    getConnections: () => connections,
    stop: () => server.stop(true),
  };
}

describe("@dex/adapter-cache", () => {
  const savedRedisUrl = Bun.env.REDIS_URL;

  beforeEach(() => {
    delete Bun.env.REDIS_URL;
  });

  afterEach(() => {
    if (savedRedisUrl === undefined) {
      delete Bun.env.REDIS_URL;
    } else {
      Bun.env.REDIS_URL = savedRedisUrl;
    }
  });

  test("does not throw at creation when REDIS_URL is missing, throws clear error on first Redis call", async () => {
    const cache = createCache();

    await expect(cache.get("user:1")).rejects.toThrow(/REDIS_URL/i);
    await expect(cache.set("user:1", { name: "Ada" }, 60)).rejects.toThrow(
      /REDIS_URL/i,
    );
    await expect(cache.has("user:1")).rejects.toThrow(/REDIS_URL/i);
    await expect(cache.del("user:1")).rejects.toThrow(/REDIS_URL/i);
    await expect(cache.remember("user:1", 60, () => "x")).rejects.toThrow(
      /REDIS_URL/i,
    );
  });

  test("resolves REDIS_URL lazily on first call and executes JSON + EX commands over Bun RedisClient", async () => {
    const server = startMockRespServer();
    const { recordedCommands } = server;

    const cache = createCache({ prefix: "dex:" });

    try {
      // Set REDIS_URL AFTER createCache() to prove lazy resolution
      Bun.env.REDIS_URL = `redis://127.0.0.1:${server.port}`;

      expect(await cache.has("profile")).toBe(false);
      expect(await cache.get("profile")).toBeNull();

      await cache.set("profile", { id: 7, role: "admin" }, 120);
      expect(await cache.has("profile")).toBe(true);
      expect(await cache.get<{ id: number; role: string }>("profile")).toEqual({
        id: 7,
        role: "admin",
      });

      const setCmd = recordedCommands.find((c) => c[0]?.toUpperCase() === "SET");
      expect(setCmd).toEqual([
        "SET",
        "dex:profile",
        JSON.stringify({ id: 7, role: "admin" }),
        "EX",
        "120",
      ]);

      await cache.del("profile");
      expect(await cache.has("profile")).toBe(false);
    } finally {
      await cache.close?.();
      server.stop();
    }
  });

  test("supports custom provider with remember() caching miss and skipping compute on hit", async () => {
    const map = new Map<string, { value: unknown; ttl?: number }>();
    const customProvider: CustomCacheProvider = {
      async get<T = unknown>(key: string): Promise<T | null> {
        return map.has(key) ? (map.get(key)!.value as T) : null;
      },
      async set<T = unknown>(
        key: string,
        value: T,
        ttlSeconds?: number,
      ): Promise<void> {
        map.set(key, { value, ttl: ttlSeconds });
      },
      async del(key: string): Promise<void> {
        map.delete(key);
      },
      async has(key: string): Promise<boolean> {
        return map.has(key);
      },
    };

    const cache: DexCache = createCache({ provider: customProvider });
    let computeCount = 0;

    const first = await cache.remember("stats:daily", 300, async () => {
      computeCount++;
      return { views: 42 };
    });
    expect(first).toEqual({ views: 42 });
    expect(computeCount).toBe(1);
    expect(map.get("stats:daily")?.ttl).toBe(300);

    const second = await cache.remember("stats:daily", 300, async () => {
      computeCount++;
      return { views: 999 };
    });
    expect(second).toEqual({ views: 42 });
    expect(computeCount).toBe(1);
  });

  test("supports url getter function, set(k, undefined), non-finite ttlSeconds rejection, cached null, and concurrent remember() coalescing in Redis cache", async () => {
    const server = startMockRespServer();

    let dynamicUrl: string | undefined;
    const cache = createCache({ url: () => dynamicUrl, prefix: "fn:" });

    try {
      dynamicUrl = `redis://127.0.0.1:${server.port}`;

      // set(k, undefined) should not throw
      await cache.set("undef-key", undefined, 60);
      expect(await cache.has("undef-key")).toBe(true);
      expect(await cache.get("undef-key")).toBeNull();

      // non-finite ttlSeconds should be rejected
      await expect(cache.set("bad-ttl", "x", Number.NaN)).rejects.toThrow(/ttlSeconds/i);
      await expect(cache.set("bad-ttl", "x", Number.POSITIVE_INFINITY)).rejects.toThrow(/ttlSeconds/i);

      // remember() caches null without recomputing
      let nullComputeCount = 0;
      const n1 = await cache.remember("nullable-key", 60, async () => {
        nullComputeCount++;
        return null;
      });
      const n2 = await cache.remember("nullable-key", 60, async () => {
        nullComputeCount++;
        return "should-not-run";
      });
      expect(n1).toBeNull();
      expect(n2).toBeNull();
      expect(nullComputeCount).toBe(1);

      // remember() coalesces concurrent stampedes
      let stampedeCount = 0;
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          cache.remember("stampede-key", 60, async () => {
            stampedeCount++;
            await Bun.sleep(20);
            return { ok: true, n: stampedeCount };
          }),
        ),
      );
      expect(stampedeCount).toBe(1);
      for (const r of results) {
        expect(r).toEqual({ ok: true, n: 1 });
      }
    } finally {
      await cache.close?.();
      server.stop();
    }
  });

  test("custom provider remember() caches null and coalesces concurrent calls", async () => {
    const map = new Map<string, unknown>();
    const customProvider: CustomCacheProvider = {
      async get<T = unknown>(key: string): Promise<T | null> {
        return map.has(key) ? (map.get(key) as T) : null;
      },
      async set<T = unknown>(key: string, value: T): Promise<void> {
        map.set(key, value);
      },
      async del(key: string): Promise<void> {
        map.delete(key);
      },
      async has(key: string): Promise<boolean> {
        return map.has(key);
      },
    };

    const cache = createCache({ provider: customProvider });
    let nullRuns = 0;
    expect(
      await cache.remember("null-item", 60, () => {
        nullRuns++;
        return null;
      }),
    ).toBeNull();
    expect(
      await cache.remember("null-item", 60, () => {
        nullRuns++;
        return "recomputed";
      }),
    ).toBeNull();
    expect(nullRuns).toBe(1);

    let concurrentRuns = 0;
    const out = await Promise.all([
      cache.remember("hot", 60, async () => {
        concurrentRuns++;
        await Bun.sleep(15);
        return 42;
      }),
      cache.remember("hot", 60, async () => {
        concurrentRuns++;
        return 99;
      }),
    ]);
    expect(concurrentRuns).toBe(1);
    expect(out).toEqual([42, 42]);
  });

  test("deletes key on ttlSeconds <= 0, cleans up inFlight on remember() rejection, and reconnects cleanly after close()", async () => {
    const server = startMockRespServer();
    const { recordedCommands } = server;

    const cache = createCache({
      url: `redis://127.0.0.1:${server.port}`,
      prefix: "edge:",
    });

    try {
      // ttlSeconds === 0 and ttlSeconds < 0 delete existing keys
      await cache.set("k", "v", 60);
      expect(await cache.has("k")).toBe(true);
      await cache.set("k", "v", 0);
      expect(await cache.has("k")).toBe(false);
      expect(await cache.get("k")).toBeNull();

      await cache.set("k", "v2", 60);
      expect(await cache.get<string>("k")).toBe("v2");
      await cache.set("k", "v2", -5);
      expect(await cache.has("k")).toBe(false);
      expect(await cache.get("k")).toBeNull();

      const delCommands = recordedCommands.filter(
        (c) => c[0]?.toUpperCase() === "DEL" && c[1] === "edge:k",
      );
      expect(delCommands).toHaveLength(2);

      // remember() rejection cleans up inFlight so subsequent call succeeds
      await expect(
        cache.remember("err", 60, () => Promise.reject(new Error("boom"))),
      ).rejects.toThrow("boom");

      expect(await cache.remember("err", 60, () => "ok")).toBe("ok");
      expect(await cache.get<string>("err")).toBe("ok");

      // close() followed by get() reconnects cleanly on a fresh connection
      expect(server.getConnections()).toBe(1);
      await cache.close?.();
      expect(await cache.get<string>("err")).toBe("ok");
      expect(server.getConnections()).toBe(2);
    } finally {
      await cache.close?.();
      server.stop();
    }
  });

  test("distinguishes undefined sentinel from cached null in round-trip", async () => {
    const server = startMockRespServer();
    const cache = createCache({
      url: `redis://127.0.0.1:${server.port}`,
      prefix: "sentinel:",
    });

    try {
      await cache.set("undef-val", undefined, 60);
      await cache.set("null-val", null, 60);

      expect(await cache.has("undef-val")).toBe(true);
      expect(await cache.has("null-val")).toBe(true);
      expect(await cache.get("undef-val")).toBeNull();
      expect(await cache.get("null-val")).toBeNull();
      expect(server.store.get("sentinel:undef-val")).toBe("\x00__dex_undefined__");
      expect(server.store.get("sentinel:null-val")).toBe("null");

      let undefFallbackRuns = 0;
      const remUndef = await cache.remember<string | undefined>(
        "undef-val",
        60,
        () => {
          undefFallbackRuns++;
          return "should-not-compute";
        },
      );
      expect(remUndef).toBeUndefined();
      expect(undefFallbackRuns).toBe(0);

      let nullFallbackRuns = 0;
      const remNull = await cache.remember<string | null>(
        "null-val",
        60,
        () => {
          nullFallbackRuns++;
          return "should-not-compute";
        },
      );
      expect(remNull).toBeNull();
      expect(nullFallbackRuns).toBe(0);

      // remember() computing undefined caches sentinel and returns undefined on hit
      let remUndefRuns = 0;
      const firstUndef = await cache.remember<string | undefined>(
        "computed-undef",
        60,
        () => {
          remUndefRuns++;
          return undefined;
        },
      );
      const secondUndef = await cache.remember<string | undefined>(
        "computed-undef",
        60,
        () => {
          remUndefRuns++;
          return "later";
        },
      );
      expect(firstUndef).toBeUndefined();
      expect(secondUndef).toBeUndefined();
      expect(remUndefRuns).toBe(1);
    } finally {
      await cache.close?.();
      server.stop();
    }
  });

  test("handles close() racing with in-flight getClient() connection safely", async () => {
    let holdFirstHello = true;
    let releaseFirstHello: (() => void) | null = null;
    let resolveHelloSeen: (() => void) | null = null;
    const helloSeen = new Promise<void>((resolve) => {
      resolveHelloSeen = resolve;
    });

    const server = startMockRespServer({
      onHello(respond) {
        if (holdFirstHello) {
          holdFirstHello = false;
          releaseFirstHello = respond;
          resolveHelloSeen?.();
          return;
        }
        respond();
      },
    });

    const cache = createCache({
      url: `redis://127.0.0.1:${server.port}`,
      prefix: "race:",
    });

    try {
      const pendingGet = cache.get("race-key");
      await helloSeen;

      const pendingClose = cache.close?.();
      releaseFirstHello!();

      await pendingClose;
      await expect(pendingGet).rejects.toThrow(/Redis cache connection was closed/i);

      // Subsequent operations reconnect cleanly on a fresh client
      await cache.set("after-race", "recovered", 60);
      expect(await cache.get<string>("after-race")).toBe("recovered");
    } finally {
      await cache.close?.();
      server.stop();
    }
  });

  test("supports cache.ping(), fractional ttlSeconds (Math.ceil), EX expiry enforcement, and corrupted non-JSON Redis values", async () => {
    const server = startMockRespServer();
    const cache = createCache({
      url: `redis://127.0.0.1:${server.port}`,
      prefix: "ttl:",
    });

    try {
      expect(await cache.ping?.()).toBe("PONG");

      // Fractional ttlSeconds rounds up via Math.ceil
      await cache.set("frac", "rounded", 1.2);
      const fracSet = server.recordedCommands.find(
        (c) => c[0]?.toUpperCase() === "SET" && c[1] === "ttl:frac",
      );
      expect(fracSet).toEqual(["SET", "ttl:frac", JSON.stringify("rounded"), "EX", "2"]);

      // EX TTL is enforced on the RESP server (0.4 -> Math.ceil = 1s)
      await cache.set("short", "ephemeral", 0.4);
      expect(await cache.has("short")).toBe(true);
      expect(await cache.get<string>("short")).toBe("ephemeral");
      await Bun.sleep(1050);
      expect(await cache.has("short")).toBe(false);
      expect(await cache.get("short")).toBeNull();

      // Corrupted non-JSON Redis value returns null on get() and triggers recompute in remember()
      server.store.set("ttl:corrupt", "{not-valid-json");
      expect(await cache.get("corrupt")).toBeNull();

      let repairedCalls = 0;
      const repaired = await cache.remember("corrupt", 60, () => {
        repairedCalls++;
        return { fixed: true };
      });
      expect(repairedCalls).toBe(1);
      expect(repaired).toEqual({ fixed: true });
      expect(await cache.get<{ fixed: boolean }>("corrupt")).toEqual({ fixed: true });
    } finally {
      await cache.close?.();
      server.stop();
    }
  });

  test("wrapCustomProvider forwards ping()/close() when present, omits when absent, and preserves custom remember()", async () => {
    const map = new Map<string, unknown>();
    let pingCalls = 0;
    let closeCalls = 0;

    const withLifecycle = createCache({
      provider: {
        async get<T = unknown>(key: string): Promise<T | null> {
          return map.has(key) ? (map.get(key) as T) : null;
        },
        async set<T = unknown>(key: string, value: T): Promise<void> {
          map.set(key, value);
        },
        async del(key: string): Promise<void> {
          map.delete(key);
        },
        async has(key: string): Promise<boolean> {
          return map.has(key);
        },
        async ping() {
          pingCalls++;
          return "CUSTOM_PONG";
        },
        async close() {
          closeCalls++;
        },
      },
    });

    expect(await withLifecycle.ping?.()).toBe("CUSTOM_PONG");
    await withLifecycle.close?.();
    expect(pingCalls).toBe(1);
    expect(closeCalls).toBe(1);

    const withoutLifecycle = createCache({
      provider: {
        async get() {
          return null;
        },
        async set() {},
        async del() {},
        async has() {
          return false;
        },
      },
    });
    expect(withoutLifecycle.ping).toBeUndefined();
    expect(withoutLifecycle.close).toBeUndefined();

    let customRememberCalls = 0;
    const providerWithRemember: DexCache = {
      async get() {
        return null;
      },
      async set() {},
      async del() {},
      async has() {
        return false;
      },
      async remember<T>(_key: string, _ttl: number, fn: () => Promise<T> | T) {
        customRememberCalls++;
        return await fn();
      },
    };
    const passthrough = createCache({ provider: providerWithRemember });
    expect(passthrough).toBe(providerWithRemember);
    expect(await passthrough.remember("k", 10, () => "custom-rem")).toBe("custom-rem");
    expect(customRememberCalls).toBe(1);
  });
});
