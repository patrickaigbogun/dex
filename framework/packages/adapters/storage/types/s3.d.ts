import type { DexStreamingStorage } from "./types.ts";
export interface S3Credentials {
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
}
export interface S3StorageConfig {
    bucket?: string;
    endpoint?: string;
    accessKeyId?: string | (() => string | undefined);
    secretAccessKey?: string | (() => string | undefined);
    sessionToken?: string | (() => string | undefined);
    credentials?: () => S3Credentials | Promise<S3Credentials>;
    region?: string;
    virtualHostedStyle?: boolean;
}
/**
 * Creates an S3-compatible storage driver backed by Bun's native S3Client.
 * Environment variables and dynamic credentials are resolved lazily.
 */
export declare function createS3Storage(cfg?: S3StorageConfig): DexStreamingStorage;
