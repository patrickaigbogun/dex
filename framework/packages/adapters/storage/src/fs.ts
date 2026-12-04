import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { DexStorage, StorageData, StoragePutOptions } from "./types.ts";

export interface FsStorageConfig {
  rootDir: string;
}

function validateRelativeKey(key: string, allowEmpty = false): string {
  if (key.includes("\0")) {
    throw new Error("Invalid storage key: null byte is not allowed");
  }
  if (!allowEmpty && key.length === 0) {
    throw new Error("Invalid storage key: key must not be empty");
  }
  if (key.startsWith("/") || key.startsWith("\\")) {
    throw new Error(`Invalid storage key "${key}": leading slash is not allowed`);
  }
  if (key.includes("\\")) {
    throw new Error(`Invalid storage key "${key}": backslash is not allowed`);
  }
  if (/^[a-zA-Z]:/.test(key)) {
    throw new Error(`Invalid storage key "${key}": drive prefix is not allowed`);
  }

  const segments = key.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      throw new Error(
        `Invalid storage key "${key}": path traversal ("..") is not allowed`,
      );
    }
    if (segment === ".") {
      throw new Error(
        `Invalid storage key "${key}": dot segment (".") is not allowed`,
      );
    }
  }

  return key;
}

function resolveInsideRoot(rootAbs: string, key: string): string {
  validateRelativeKey(key, false);
  const resolved = path.resolve(rootAbs, key);
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
  if (!resolved.startsWith(rootPrefix)) {
    throw new Error(
      `Invalid storage key "${key}": resolved path escapes rootDir`,
    );
  }
  return resolved;
}

async function assertRealpathContained(rootAbs: string, target: string): Promise<void> {
  let rootReal: string;
  try {
    rootReal = await realpath(rootAbs);
  } catch {
    rootReal = rootAbs;
  }

  // Walk up until an existing path is found to verify no symlink escapes rootDir.
  let current = target;
  while (true) {
    try {
      const currentReal = await realpath(current);
      const rootPrefix = rootReal.endsWith(path.sep)
        ? rootReal
        : rootReal + path.sep;
      if (currentReal !== rootReal && !currentReal.startsWith(rootPrefix)) {
        throw new Error(
          `Invalid storage key: symlink target "${currentReal}" escapes rootDir`,
        );
      }
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) return;
      current = parent;
    }
  }
}

/**
 * Creates a local filesystem storage driver using Bun.file, Bun.write, and Bun.Glob
 * with strict path-traversal rejection.
 */
export function createFsStorage(cfg: FsStorageConfig | string): DexStorage {
  const rootDir = typeof cfg === "string" ? cfg : cfg.rootDir;
  if (!rootDir) {
    throw new Error("FsStorage requires a non-empty rootDir");
  }
  const rootAbs = path.resolve(rootDir);

  return {
    async put(
      key: string,
      data: StorageData,
      _opts?: StoragePutOptions,
    ): Promise<void> {
      const target = resolveInsideRoot(rootAbs, key);
      await mkdir(rootAbs, { recursive: true });
      await assertRealpathContained(rootAbs, target);
      await mkdir(path.dirname(target), { recursive: true });
      await Bun.write(target, data);
    },

    async get(key: string): Promise<Uint8Array | null> {
      const target = resolveInsideRoot(rootAbs, key);
      await assertRealpathContained(rootAbs, target);
      const file = Bun.file(target);
      if (!(await file.exists())) {
        return null;
      }
      return await file.bytes();
    },

    async getText(key: string): Promise<string | null> {
      const target = resolveInsideRoot(rootAbs, key);
      await assertRealpathContained(rootAbs, target);
      const file = Bun.file(target);
      if (!(await file.exists())) {
        return null;
      }
      return await file.text();
    },

    async delete(key: string): Promise<void> {
      const target = resolveInsideRoot(rootAbs, key);
      await assertRealpathContained(rootAbs, target);
      const file = Bun.file(target);
      if (await file.exists()) {
        await file.delete();
      }
    },

    async exists(key: string): Promise<boolean> {
      const target = resolveInsideRoot(rootAbs, key);
      await assertRealpathContained(rootAbs, target);
      return await Bun.file(target).exists();
    },

    async list(prefix = ""): Promise<string[]> {
      if (prefix !== "") {
        validateRelativeKey(prefix, true);
      }
      const glob = new Bun.Glob("**/*");
      const results: string[] = [];
      try {
        for await (const rel of glob.scan({ cwd: rootAbs, onlyFiles: true })) {
          const normalized = rel.split(path.sep).join("/");
          if (!prefix || normalized.startsWith(prefix)) {
            results.push(normalized);
          }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return [];
        }
        throw err;
      }
      results.sort();
      return results;
    },
  };
}
