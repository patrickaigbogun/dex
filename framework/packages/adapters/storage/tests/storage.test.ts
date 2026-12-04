import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createBrowserStorage,
  createFsStorage,
  createS3Storage,
  createStorageAdapter,
  type DexStorage,
} from "../src/index.ts";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    const keys = Array.from(this.map.keys());
    return keys[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe("@dex/adapter-storage", () => {
  describe("FS driver", () => {
    let rootDir = "";
    let outsideDir = "";

    beforeEach(async () => {
      rootDir = await mkdtemp(path.join(os.tmpdir(), "dex-fs-storage-"));
      outsideDir = await mkdtemp(path.join(os.tmpdir(), "dex-fs-outside-"));
    });

    afterEach(async () => {
      await rm(rootDir, { recursive: true, force: true });
      await rm(outsideDir, { recursive: true, force: true });
    });

    test("supports full CRUD and prefix listing", async () => {
      const storage = createStorageAdapter({ driver: "fs", rootDir });

      expect(await storage.exists("notes/hello.txt")).toBe(false);
      expect(await storage.get("notes/hello.txt")).toBeNull();
      expect(await storage.getText("notes/hello.txt")).toBeNull();
      expect(await storage.list()).toEqual([]);

      await storage.put("notes/hello.txt", "Hello Dex");
      await storage.put("notes/sub/bin.dat", new Uint8Array([1, 2, 3, 4]));
      await storage.put("images/logo.png", "png-bytes");

      expect(await storage.exists("notes/hello.txt")).toBe(true);
      expect(await storage.getText("notes/hello.txt")).toBe("Hello Dex");
      expect(await storage.get("notes/sub/bin.dat")).toEqual(
        new Uint8Array([1, 2, 3, 4]),
      );

      expect(await storage.list()).toEqual([
        "images/logo.png",
        "notes/hello.txt",
        "notes/sub/bin.dat",
      ]);
      expect(await storage.list("notes/")).toEqual([
        "notes/hello.txt",
        "notes/sub/bin.dat",
      ]);

      await storage.delete("notes/hello.txt");
      expect(await storage.exists("notes/hello.txt")).toBe(false);
      expect(await storage.getText("notes/hello.txt")).toBeNull();

      // Deleting a non-existent key is idempotent
      await expect(storage.delete("notes/hello.txt")).resolves.toBeUndefined();
    });

    test("rejects path traversal, null bytes, leading slashes, and symlink escapes", async () => {
      const storage = createFsStorage({ rootDir });

      const badKeys = [
        "",
        "../secret.txt",
        "a/../../secret.txt",
        "/etc/passwd",
        "foo\\bar.txt",
        "bad\0key.txt",
        "./relative.txt",
        "C:drive.txt",
      ];

      for (const key of badKeys) {
        await expect(storage.put(key, "x")).rejects.toThrow();
        await expect(storage.get(key)).rejects.toThrow();
        await expect(storage.getText(key)).rejects.toThrow();
        await expect(storage.delete(key)).rejects.toThrow();
        await expect(storage.exists(key)).rejects.toThrow();
      }

      await expect(storage.list("../")).rejects.toThrow();
      await expect(storage.list("/abs")).rejects.toThrow();
      await expect(storage.list("bad\0prefix")).rejects.toThrow();

      // Symlink pointing outside rootDir must be rejected
      await Bun.write(path.join(outsideDir, "secret.txt"), "top-secret");
      await symlink(outsideDir, path.join(rootDir, "escape-link"));
      await expect(
        storage.getText("escape-link/secret.txt"),
      ).rejects.toThrow(/escapes rootDir/i);
    });

    test("creates non-existent rootDir before realpath check in put()", async () => {
      const nonExistentRoot = path.join(rootDir, "nested", "new-root");
      const storage = createFsStorage({ rootDir: nonExistentRoot });
      await storage.put("hello.txt", "world");
      expect(await storage.getText("hello.txt")).toBe("world");
    });
  });

  describe("Browser storage", () => {
    test("stores typed JSON values, enforces TTL expiry, and isolates prefixes", async () => {
      const backing = new MemoryStorage();
      const appA = createBrowserStorage({
        area: "local",
        prefix: "appA:",
        storage: backing,
      });
      const appB = createBrowserStorage({
        area: "local",
        prefix: "appB:",
        storage: backing,
      });

      interface UserPrefs {
        theme: "light" | "dark";
        count: number;
      }

      appA.set<UserPrefs>("prefs", { theme: "dark", count: 3 });
      appA.set("nullable", null);
      appB.set("prefs", { theme: "light", count: 99 });

      expect(appA.get<UserPrefs>("prefs")).toEqual({ theme: "dark", count: 3 });
      expect(appA.has("nullable")).toBe(true);
      expect(appA.get("nullable")).toBeNull();
      expect(appB.get<UserPrefs>("prefs")).toEqual({
        theme: "light",
        count: 99,
      });

      expect(appA.keys().sort()).toEqual(["nullable", "prefs"]);
      expect(appB.keys()).toEqual(["prefs"]);

      // TTL expiry
      appA.set("ephemeral", { token: "abc" }, { ttlMs: 25 });
      expect(appA.get<{ token: string }>("ephemeral")).toEqual({ token: "abc" });
      await Bun.sleep(40);
      expect(appA.get("ephemeral")).toBeNull();
      expect(appA.has("ephemeral")).toBe(false);
      expect(appA.keys().sort()).toEqual(["nullable", "prefs"]);

      // Clear only affects appA prefix
      appA.clear();
      expect(appA.keys()).toEqual([]);
      expect(appA.get("prefs")).toBeNull();
      expect(appB.get<UserPrefs>("prefs")).toEqual({
        theme: "light",
        count: 99,
      });

      appB.delete("prefs");
      expect(appB.keys()).toEqual([]);

      // undefined value deletes instead of corrupting entry, and non-finite ttlMs is rejected
      appA.set("temp", "val");
      expect(appA.get<string>("temp")).toBe("val");
      appA.set("temp", undefined);
      expect(appA.has("temp")).toBe(false);
      expect(appA.get("temp")).toBeNull();

      expect(() => appA.set("bad-nan", "x", { ttlMs: Number.NaN })).toThrow(/ttlMs/i);
      expect(() =>
        appA.set("bad-inf", "x", { ttlMs: Number.POSITIVE_INFINITY }),
      ).toThrow(/ttlMs/i);
    });
  });

  describe("S3 driver lazy env resolution and custom provider", () => {
    const savedEnv: Record<string, string | undefined> = {};
    const envKeys = [
      "S3_BUCKET",
      "S3_ENDPOINT",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
      "S3_REGION",
    ];

    beforeEach(() => {
      for (const k of envKeys) {
        savedEnv[k] = Bun.env[k];
        delete Bun.env[k];
      }
    });

    afterEach(() => {
      for (const k of envKeys) {
        if (savedEnv[k] === undefined) {
          delete Bun.env[k];
        } else {
          Bun.env[k] = savedEnv[k];
        }
      }
    });

    test("resolves S3 env vars lazily on first call rather than at creation", () => {
      const s3 = createS3Storage();

      // Set env vars AFTER createS3Storage()
      Bun.env.S3_BUCKET = "lazy-bucket";
      Bun.env.S3_ENDPOINT = "https://s3.us-east-1.amazonaws.com";
      Bun.env.S3_ACCESS_KEY_ID = "test-key";
      Bun.env.S3_SECRET_ACCESS_KEY = "test-secret";
      Bun.env.S3_REGION = "us-east-1";

      const url = s3.presign?.("uploads/avatar.png", {
        expiresIn: 600,
        method: "PUT",
      });
      expect(typeof url).toBe("string");
      expect(url).toContain("lazy-bucket");
      expect(url).toContain("uploads/avatar.png");
    });

    test("supports custom provider override", async () => {
      const store = new Map<string, Uint8Array>();
      const customProvider: DexStorage = {
        async put(key, data) {
          if (typeof data === "string") {
            store.set(key, new TextEncoder().encode(data));
          } else if (data instanceof Uint8Array) {
            store.set(key, data);
          } else if (
            data instanceof ArrayBuffer ||
            data instanceof SharedArrayBuffer
          ) {
            store.set(key, new Uint8Array(data));
          } else if (ArrayBuffer.isView(data)) {
            store.set(
              key,
              new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
            );
          } else {
            store.set(key, new Uint8Array(await data.arrayBuffer()));
          }
        },
        async get(key) {
          return store.get(key) ?? null;
        },
        async getText(key) {
          const val = store.get(key);
          return val ? new TextDecoder().decode(val) : null;
        },
        async delete(key) {
          store.delete(key);
        },
        async exists(key) {
          return store.has(key);
        },
        async list(prefix = "") {
          return Array.from(store.keys()).filter((k) => k.startsWith(prefix));
        },
      };

      const adapter = createStorageAdapter({ provider: customProvider });
      expect(adapter).toBe(customProvider);

      await adapter.put("custom/doc.txt", "hello custom");
      expect(await adapter.exists("custom/doc.txt")).toBe(true);
      expect(await adapter.getText("custom/doc.txt")).toBe("hello custom");
      expect(await adapter.list("custom/")).toEqual(["custom/doc.txt"]);
      await adapter.delete("custom/doc.txt");
      expect(await adapter.exists("custom/doc.txt")).toBe(false);
    });

    test("get() and getText() return null on 404 without double HEAD exists() request", async () => {
      const methods: string[] = [];
      const srv = Bun.serve({
        port: 0,
        fetch(req) {
          methods.push(req.method);
          return new Response("<Error><Code>NoSuchKey</Code></Error>", {
            status: 404,
          });
        },
      });

      try {
        const s3 = createS3Storage({
          bucket: "test-bucket",
          endpoint: srv.url.origin,
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
        });

        expect(await s3.get("missing.bin")).toBeNull();
        expect(await s3.getText("missing.txt")).toBeNull();
        expect(methods).toEqual(["GET", "GET"]);
      } finally {
        srv.stop(true);
      }
    });
  });
});
