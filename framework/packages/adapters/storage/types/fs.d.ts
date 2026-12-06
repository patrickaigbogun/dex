import type { DexStreamingStorage } from "./types.ts";
export interface FsStorageConfig {
    rootDir: string;
}
/**
 * Creates a local filesystem storage driver using Bun.file, Bun.write, and Bun.Glob
 * with strict path-traversal rejection.
 */
export declare function createFsStorage(cfg: FsStorageConfig | string): DexStreamingStorage;
