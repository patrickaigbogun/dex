import { lstat, mkdir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import type {
  DexStreamingStorage,
  StorageData,
  StorageListOptions,
  StorageListResult,
  StoragePutOptions,
} from "./types.ts";

export interface FsStorageConfig {
  rootDir: string;
}

function validateRelativeKey(key: string): string {
  if (key.includes("\0")) {
    throw new Error("Invalid storage key: null byte is not allowed");
  }
  if (key.length === 0) {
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
    if (segment.length === 0) {
      throw new Error(
        `Invalid storage key "${key}": empty path segment is not allowed`,
      );
    }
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

function validateRelativePrefix(prefix: string): string {
  if (prefix === "") {
    return "";
  }
  const trimmedTrailing = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  if (trimmedTrailing === "") {
    throw new Error(`Invalid storage key "${prefix}": leading slash is not allowed`);
  }
  validateRelativeKey(trimmedTrailing);
  return prefix;
}

function resolveInsideRoot(rootAbs: string, key: string): string {
  validateRelativeKey(key);
  const resolved = path.resolve(rootAbs, key);
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
  if (!resolved.startsWith(rootPrefix)) {
    throw new Error(
      `Invalid storage key "${key}": resolved path escapes rootDir`,
    );
  }
  return resolved;
}

async function resolveRealPathWithTail(
  targetPath: string,
  rejectDanglingSymlink: boolean,
): Promise<string> {
  const tail: string[] = [];
  let current = targetPath;

  while (true) {
    try {
      const currentReal = await realpath(current);
      return tail.length === 0
        ? currentReal
        : path.join(currentReal, ...tail.reverse());
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }

      if (rejectDanglingSymlink) {
        try {
          const st = await lstat(current);
          if (st.isSymbolicLink()) {
            throw new Error(
              `Invalid storage key: dangling symlink "${current}" escapes rootDir`,
            );
          }
        } catch (lstatErr) {
          if ((lstatErr as NodeJS.ErrnoException)?.code !== "ENOENT") {
            throw lstatErr;
          }
        }
      }

      const parent = path.dirname(current);
      if (parent === current) {
        return tail.length === 0 ? current : path.join(current, ...tail.reverse());
      }
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

async function assertRealpathContained(rootAbs: string, target: string): Promise<void> {
  const rootReal = await resolveRealPathWithTail(rootAbs, false);
  const targetReal = await resolveRealPathWithTail(target, true);
  const rootPrefix = rootReal.endsWith(path.sep)
    ? rootReal
    : rootReal + path.sep;

  if (targetReal !== rootReal && !targetReal.startsWith(rootPrefix)) {
    throw new Error(
      `Invalid storage key: symlink target "${targetReal}" escapes rootDir`,
    );
  }
}

function insertBoundedSorted(
  arr: string[],
  value: string,
  maxSize: number,
): void {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo < maxSize) {
    arr.splice(lo, 0, value);
    if (arr.length > maxSize) {
      arr.pop();
    }
  }
}

async function resolveSafeScanDir(
  rootAbs: string,
  rootReal: string,
  dirRel: string,
): Promise<string | null> {
  if (!dirRel) {
    return rootAbs;
  }

  let current = rootAbs;
  for (const segment of dirRel.split("/")) {
    current = path.join(current, segment);
    try {
      const st = await lstat(current);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        return null;
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return null;
      }
      throw err;
    }
  }

  try {
    const dirReal = await realpath(current);
    const rootPrefix = rootReal.endsWith(path.sep)
      ? rootReal
      : rootReal + path.sep;
    if (dirReal !== rootReal && !dirReal.startsWith(rootPrefix)) {
      return null;
    }
    return current;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw err;
  }
}

/**
 * Creates a local filesystem storage driver using Bun.file, Bun.write, and Bun.Glob
 * with strict path-traversal rejection.
 */
export function createFsStorage(cfg: FsStorageConfig | string): DexStreamingStorage {
  const rootDir = typeof cfg === "string" ? cfg : cfg.rootDir;
  if (!rootDir) {
    throw new Error("FsStorage requires a non-empty rootDir");
  }
  const rootAbs = path.resolve(rootDir);

  async function list(prefix?: string): Promise<string[]>;
  async function list(
    prefix: string | undefined,
    opts: StorageListOptions,
  ): Promise<StorageListResult>;
  async function list(
    prefix = "",
    opts?: StorageListOptions,
  ): Promise<string[] | StorageListResult> {
    if (prefix !== "") {
      validateRelativePrefix(prefix);
    }

    const isPaginated = opts !== undefined;
    const limit = opts?.limit ?? 1000;
    if (opts?.limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      throw new Error(`Invalid list limit: ${String(opts.limit)}`);
    }
    const cursor = opts?.cursor;

    let rootReal: string;
    try {
      rootReal = await realpath(rootAbs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return isPaginated ? { keys: [] } : [];
      }
      throw err;
    }
    const rootPrefix = rootReal.endsWith(path.sep)
      ? rootReal
      : rootReal + path.sep;

    const lastSlash = prefix.lastIndexOf("/");
    const dirRel = lastSlash >= 0 ? prefix.slice(0, lastSlash) : "";
    const scanDirAbs = await resolveSafeScanDir(rootAbs, rootReal, dirRel);
    if (!scanDirAbs) {
      return isPaginated ? { keys: [] } : [];
    }
    const scanSubdirRel = dirRel ? `${dirRel}/` : "";

    const glob = new Bun.Glob("**/*");
    const results: string[] = [];

    try {
      for await (const rel of glob.scan({
        cwd: scanDirAbs,
        onlyFiles: true,
        followSymlinks: false,
      })) {
        const normalized = `${scanSubdirRel}${rel.split(path.sep).join("/")}`;
        if (prefix && !normalized.startsWith(prefix)) {
          continue;
        }
        if (isPaginated && cursor !== undefined && normalized <= cursor) {
          continue;
        }

        const fullPath = path.join(scanDirAbs, rel);
        try {
          const st = await lstat(fullPath);
          if (st.isSymbolicLink() || !st.isFile()) {
            continue;
          }
          const entryReal = await realpath(fullPath);
          if (!entryReal.startsWith(rootPrefix)) {
            continue;
          }
        } catch (entryErr) {
          if ((entryErr as NodeJS.ErrnoException)?.code === "ENOENT") {
            continue;
          }
          throw entryErr;
        }

        if (isPaginated) {
          insertBoundedSorted(results, normalized, limit + 1);
        } else {
          results.push(normalized);
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return isPaginated ? { keys: [] } : [];
      }
      throw err;
    }

    if (isPaginated) {
      const hasMore = results.length > limit;
      const keys = hasMore ? results.slice(0, limit) : results;
      return hasMore
        ? { keys, cursor: keys[keys.length - 1] }
        : { keys };
    }

    results.sort();
    return results;
  }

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

    async putStream(
      key: string,
      stream: ReadableStream<Uint8Array>,
      _opts?: StoragePutOptions,
    ): Promise<void> {
      const target = resolveInsideRoot(rootAbs, key);
      await mkdir(rootAbs, { recursive: true });
      await assertRealpathContained(rootAbs, target);
      await mkdir(path.dirname(target), { recursive: true });

      const writer = Bun.file(target).writer();
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            writer.write(value);
          }
        }
        await writer.end();
      } catch (err) {
        await reader.cancel(err).catch(() => {});
        await Promise.resolve(
          writer.end(err instanceof Error ? err : new Error(String(err))),
        ).catch(() => {});
        await unlink(target).catch(() => {});
        throw err;
      }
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

    async getStream(key: string): Promise<ReadableStream<Uint8Array> | null> {
      const target = resolveInsideRoot(rootAbs, key);
      await assertRealpathContained(rootAbs, target);
      const file = Bun.file(target);
      if (!(await file.exists())) {
        return null;
      }
      return file.stream();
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

    list,
  };
}
