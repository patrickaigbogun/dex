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

interface StoredEntry<T = unknown> {
  v: T;
  exp?: number;
}

function resolveStorage(cfg: BrowserStorageConfig): Storage {
  if (cfg.storage) {
    return cfg.storage;
  }
  const area = cfg.area ?? "local";
  const candidate =
    area === "session"
      ? (globalThis as { sessionStorage?: Storage }).sessionStorage
      : (globalThis as { localStorage?: Storage }).localStorage;

  if (!candidate) {
    throw new Error(
      `Browser ${area}Storage is not available in this environment; pass { storage } explicitly.`,
    );
  }
  return candidate;
}

/**
 * Creates a typed browser Storage wrapper with JSON serialization,
 * optional TTL expiration, and key-prefix isolation.
 */
export function createBrowserStorage(
  cfg: BrowserStorageConfig = {},
): BrowserStorage {
  const prefix = cfg.prefix ?? "";

  const getStore = () => resolveStorage(cfg);
  const fullKey = (key: string) => `${prefix}${key}`;

  const readEntry = <T>(
    store: Storage,
    rawKey: string,
  ): { hit: true; value: T } | { hit: false } => {
    const raw = store.getItem(rawKey);
    if (raw === null) {
      return { hit: false };
    }
    try {
      const parsed = JSON.parse(raw) as StoredEntry<T>;
      if (
        parsed &&
        typeof parsed === "object" &&
        "exp" in parsed &&
        typeof parsed.exp === "number" &&
        Date.now() >= parsed.exp
      ) {
        store.removeItem(rawKey);
        return { hit: false };
      }
      if (parsed && typeof parsed === "object" && "v" in parsed) {
        return { hit: true, value: parsed.v };
      }
      return { hit: true, value: parsed as unknown as T };
    } catch {
      return { hit: false };
    }
  };

  return {
    set<T = unknown>(
      key: string,
      value: T,
      opts?: BrowserStorageSetOptions,
    ): void {
      if (opts?.ttlMs !== undefined && !Number.isFinite(opts.ttlMs)) {
        throw new Error(`Invalid ttlMs: ${String(opts.ttlMs)}`);
      }
      const store = getStore();
      if (value === undefined) {
        store.removeItem(fullKey(key));
        return;
      }
      const entry: StoredEntry<T> = { v: value };
      if (opts?.ttlMs !== undefined) {
        entry.exp = Date.now() + opts.ttlMs;
      }
      store.setItem(fullKey(key), JSON.stringify(entry));
    },

    get<T = unknown>(key: string): T | null {
      const res = readEntry<T>(getStore(), fullKey(key));
      return res.hit ? res.value : null;
    },

    has(key: string): boolean {
      return readEntry(getStore(), fullKey(key)).hit;
    },

    delete(key: string): void {
      getStore().removeItem(fullKey(key));
    },

    clear(): void {
      const store = getStore();
      if (!prefix) {
        store.clear();
        return;
      }
      const toRemove: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k !== null && k.startsWith(prefix)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        store.removeItem(k);
      }
    },

    keys(): string[] {
      const store = getStore();
      const candidateKeys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k !== null && k.startsWith(prefix)) {
          candidateKeys.push(k);
        }
      }
      const result: string[] = [];
      for (const k of candidateKeys) {
        if (readEntry(store, k).hit) {
          result.push(k.slice(prefix.length));
        }
      }
      return result;
    },
  };
}
