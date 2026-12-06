import { type FsStorageConfig } from "./fs.ts";
import { type S3StorageConfig } from "./s3.ts";
import type { DexStorage } from "./types.ts";
export { createBrowserStorage, type BrowserStorage, type BrowserStorageClearOptions, type BrowserStorageConfig, type BrowserStorageSetOptions, } from "./browser.ts";
export { createFsStorage, type FsStorageConfig } from "./fs.ts";
export { createS3Storage, type S3Credentials, type S3StorageConfig, } from "./s3.ts";
export type { DexStorage, DexStreamingStorage, StorageData, StorageListOptions, StorageListResult, StoragePresignOptions, StoragePutOptions, } from "./types.ts";
export type StorageAdapterConfig = ({
    driver: "s3";
} & S3StorageConfig) | ({
    driver: "fs";
} & FsStorageConfig) | {
    provider: DexStorage;
};
/**
 * Creates a DexStorage adapter from a driver configuration or custom provider.
 */
export declare function createStorageAdapter(cfg: StorageAdapterConfig): DexStorage;
