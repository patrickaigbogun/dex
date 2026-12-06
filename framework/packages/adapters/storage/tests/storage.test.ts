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

    test("list() skips symlink files and symlinked directories", async () => {
      const storage = createFsStorage({ rootDir });
      await storage.put("real/visible.txt", "keep");
      await Bun.write(path.join(outsideDir, "outside.txt"), "secret");

      await symlink(
        path.join(rootDir, "real", "visible.txt"),
        path.join(rootDir, "real", "sym-internal.txt"),
      );
      await symlink(
        path.join(outsideDir, "outside.txt"),
        path.join(rootDir, "real", "sym-outside.txt"),
      );
      await symlink(outsideDir, path.join(rootDir, "sym-dir"));

      expect(await storage.list()).toEqual(["real/visible.txt"]);
      expect(await storage.list("real/")).toEqual(["real/visible.txt"]);
      expect(await storage.list("sym-dir/")).toEqual([]);
      expect(await storage.list("sym-dir/", { limit: 10 })).toEqual({ keys: [] });
    });

    test("rejects empty path segments such as a//b and a/", async () => {
      const storage = createFsStorage({ rootDir });

      for (const badKey of ["a//b", "a/"]) {
        await expect(storage.put(badKey, "x")).rejects.toThrow(/empty path segment/i);
        await expect(
          storage.putStream(badKey, new ReadableStream()),
        ).rejects.toThrow(/empty path segment/i);
        await expect(storage.get(badKey)).rejects.toThrow(/empty path segment/i);
        await expect(storage.getStream(badKey)).rejects.toThrow(/empty path segment/i);
        await expect(storage.getText(badKey)).rejects.toThrow(/empty path segment/i);
        await expect(storage.delete(badKey)).rejects.toThrow(/empty path segment/i);
        await expect(storage.exists(badKey)).rejects.toThrow(/empty path segment/i);
      }

      await expect(storage.list("a//b")).rejects.toThrow(/empty path segment/i);
      await expect(storage.list("a//")).rejects.toThrow(/empty path segment/i);
    });

    test("supports putStream() and getStream() round-trip and cleans up failed streams", async () => {
      const storage = createFsStorage({ rootDir });
      expect(await storage.getStream("streams/missing.bin")).toBeNull();

      const chunks = [
        new TextEncoder().encode("hello "),
        new Uint8Array(0),
        new TextEncoder().encode("streaming "),
        new TextEncoder().encode("world"),
      ];
      const inputStream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
      });

      await storage.putStream("streams/greeting.txt", inputStream);
      expect(await storage.getText("streams/greeting.txt")).toBe(
        "hello streaming world",
      );

      const outputStream = await storage.getStream("streams/greeting.txt");
      expect(outputStream).not.toBeNull();
      const reader = outputStream!.getReader();
      const collected: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) collected.push(value);
      }
      expect(Buffer.concat(collected).toString("utf8")).toBe(
        "hello streaming world",
      );

      const failingStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
          controller.error(new Error("stream interrupted"));
        },
      });
      await expect(
        storage.putStream("streams/broken.txt", failingStream),
      ).rejects.toThrow("stream interrupted");
      expect(await storage.exists("streams/broken.txt")).toBe(false);
    });

    test("supports paginated list() with limit and cursor", async () => {
      const storage = createFsStorage({ rootDir });
      await storage.put("page/01.txt", "1");
      await storage.put("page/02.txt", "2");
      await storage.put("page/03.txt", "3");
      await storage.put("page/04.txt", "4");
      await storage.put("page/05.txt", "5");
      await storage.put("other/99.txt", "99");

      const page1 = await storage.list("page/", { limit: 2 });
      expect(page1).toEqual({
        keys: ["page/01.txt", "page/02.txt"],
        cursor: "page/02.txt",
      });

      const page2 = await storage.list("page/", {
        limit: 2,
        cursor: page1.cursor,
      });
      expect(page2).toEqual({
        keys: ["page/03.txt", "page/04.txt"],
        cursor: "page/04.txt",
      });

      const page3 = await storage.list("page/", {
        limit: 2,
        cursor: page2.cursor,
      });
      expect(page3).toEqual({ keys: ["page/05.txt"] });
      expect(page3.cursor).toBeUndefined();

      await expect(storage.list("page/", { limit: 0 })).rejects.toThrow(
        /Invalid list limit/i,
      );
      await expect(storage.list("page/", { limit: -2 })).rejects.toThrow(
        /Invalid list limit/i,
      );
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

    test("handles corrupted JSON entries cleanly without throwing and errors when global Storage is missing", () => {
      const backing = new MemoryStorage();
      backing.setItem("app:corrupt-1", "{not-valid-json");
      backing.setItem("app:corrupt-2", "undefined");
      const storage = createBrowserStorage({
        prefix: "app:",
        storage: backing,
      });

      storage.set("valid", { ok: true });

      expect(storage.get("corrupt-1")).toBeNull();
      expect(storage.has("corrupt-1")).toBe(false);
      expect(storage.get("corrupt-2")).toBeNull();
      expect(storage.has("corrupt-2")).toBe(false);
      expect(storage.keys()).toEqual(["valid"]);

      const localOnly = createBrowserStorage({ area: "local" });
      expect(() => localOnly.get("x")).toThrow(/localStorage is not available/i);
      expect(() => localOnly.set("x", 1)).toThrow(/localStorage is not available/i);

      const sessionOnly = createBrowserStorage({ area: "session" });
      expect(() => sessionOnly.has("x")).toThrow(/sessionStorage is not available/i);
    });

    test("deletes entry when ttlMs <= 0 and guards unprefixed clear()", () => {
      const backing = new MemoryStorage();
      const prefixed = createBrowserStorage({ prefix: "ttl:", storage: backing });

      prefixed.set("zero", "initial");
      expect(prefixed.has("zero")).toBe(true);
      prefixed.set("zero", "updated", { ttlMs: 0 });
      expect(prefixed.has("zero")).toBe(false);
      expect(prefixed.get("zero")).toBeNull();

      prefixed.set("negative", "initial");
      prefixed.set("negative", "updated", { ttlMs: -50 });
      expect(prefixed.has("negative")).toBe(false);
      expect(prefixed.get("negative")).toBeNull();

      backing.setItem("unrelated:key", JSON.stringify({ v: "keep" }));
      const unprefixed = createBrowserStorage({ storage: backing });
      expect(() => unprefixed.clear()).toThrow(
        /Refusing to clear unprefixed browser storage/i,
      );
      expect(backing.getItem("unrelated:key")).not.toBeNull();

      unprefixed.clear({ force: true });
      expect(backing.length).toBe(0);

      backing.setItem("another:key", JSON.stringify({ v: "gone" }));
      const allowed = createBrowserStorage({
        storage: backing,
        allowUnprefixedClear: true,
      });
      allowed.clear();
      expect(backing.length).toBe(0);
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

    test("handles full in-memory S3 CRUD, paginated list-type=2 across 2 pages, and 403 error propagation", async () => {
      const bucketName = "test-bucket";
      const objects = new Map<string, Uint8Array>();
      const listTokensRequested: Array<string | null> = [];

      const escapeXml = (s: string) =>
        s
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&apos;");

      const extractKey = (pathname: string): string => {
        const prefix = `/${bucketName}/`;
        if (pathname.startsWith(prefix)) {
          return decodeURIComponent(pathname.slice(prefix.length));
        }
        return decodeURIComponent(pathname.replace(/^\/+/, ""));
      };

      const srv = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);

          if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
            const prefix = url.searchParams.get("prefix") ?? "";
            const token = url.searchParams.get("continuation-token");
            listTokensRequested.push(token);

            const matching = Array.from(objects.entries())
              .filter(([k]) => k.startsWith(prefix))
              .sort(([a], [b]) => a.localeCompare(b));

            const pageSize = 2;
            const offset = token ? Number(token) : 0;
            const page = matching.slice(offset, offset + pageSize);
            const isTruncated = offset + pageSize < matching.length;
            const nextToken = isTruncated ? String(offset + pageSize) : "";

            const contentsXml = page
              .map(
                ([k, bytes]) =>
                  `<Contents><Key>${escapeXml(k)}</Key><Size>${bytes.byteLength}</Size></Contents>`,
              )
              .join("");

            const xml =
              `<?xml version="1.0" encoding="UTF-8"?>` +
              `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
              `<Name>${bucketName}</Name>` +
              `<Prefix>${escapeXml(prefix)}</Prefix>` +
              `<KeyCount>${page.length}</KeyCount>` +
              `<MaxKeys>${pageSize}</MaxKeys>` +
              `<IsTruncated>${isTruncated ? "true" : "false"}</IsTruncated>` +
              (isTruncated
                ? `<NextContinuationToken>${nextToken}</NextContinuationToken>`
                : "") +
              contentsXml +
              `</ListBucketResult>`;

            return new Response(xml, {
              status: 200,
              headers: { "Content-Type": "application/xml" },
            });
          }

          const key = extractKey(url.pathname);
          if (key === "forbidden/secret.txt") {
            return new Response(
              "<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>",
              { status: 403, headers: { "Content-Type": "application/xml" } },
            );
          }

          if (req.method === "PUT") {
            const buf = new Uint8Array(await req.arrayBuffer());
            objects.set(key, buf);
            return new Response(null, { status: 200 });
          }

          if (req.method === "GET") {
            const data = objects.get(key);
            if (!data) {
              return new Response("<Error><Code>NoSuchKey</Code></Error>", {
                status: 404,
                headers: { "Content-Type": "application/xml" },
              });
            }
            return new Response(new Uint8Array(data), { status: 200 });
          }

          if (req.method === "HEAD") {
            const data = objects.get(key);
            if (!data) {
              return new Response(null, { status: 404 });
            }
            return new Response(null, {
              status: 200,
              headers: { "Content-Length": String(data.byteLength) },
            });
          }

          if (req.method === "DELETE") {
            objects.delete(key);
            return new Response(null, { status: 204 });
          }

          return new Response("Method Not Allowed", { status: 405 });
        },
      });

      try {
        const s3 = createS3Storage({
          bucket: bucketName,
          endpoint: srv.url.origin,
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
        });

        await s3.put("docs/a.txt", "alpha");
        await s3.put("docs/b.txt", "beta");
        await s3.put("docs/c.bin", new Uint8Array([9, 8, 7]));
        await s3.put("other/ignore.txt", "ignored");

        expect(await s3.exists("docs/a.txt")).toBe(true);
        expect(await s3.exists("docs/missing.txt")).toBe(false);
        expect(await s3.getText("docs/a.txt")).toBe("alpha");
        expect(await s3.get("docs/c.bin")).toEqual(new Uint8Array([9, 8, 7]));

        const listed = await s3.list("docs/");
        expect(listed).toEqual(["docs/a.txt", "docs/b.txt", "docs/c.bin"]);
        expect(listTokensRequested).toEqual([null, "2"]);

        await s3.delete("docs/b.txt");
        expect(await s3.exists("docs/b.txt")).toBe(false);
        expect(await s3.getText("docs/b.txt")).toBeNull();

        // 403 must propagate as an error rather than being swallowed as null
        await expect(s3.get("forbidden/secret.txt")).rejects.toThrow(/403|Access\s*Denied/i);
        await expect(s3.getText("forbidden/secret.txt")).rejects.toThrow(/403|Access\s*Denied/i);
      } finally {
        srv.stop(true);
      }
    });
  });
});
