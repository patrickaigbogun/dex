import type { DexStorage } from "./types.ts";
export interface S3StorageConfig {
    bucket?: string;
    endpoint?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
    region?: string;
    virtualHostedStyle?: boolean;
}
/**
 * Creates an S3-compatible storage driver backed by Bun's native S3Client.
 * Environment variables are resolved lazily on first operation.
 */
export declare function createS3Storage(cfg?: S3StorageConfig): DexStorage;
