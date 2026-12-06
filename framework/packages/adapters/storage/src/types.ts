export type StorageData =
  | string
  | NodeJS.TypedArray
  | ArrayBuffer
  | SharedArrayBuffer
  | Blob;

export interface StoragePutOptions {
  contentType?: string;
  acl?:
    | "private"
    | "public-read"
    | "public-read-write"
    | "aws-exec-read"
    | "authenticated-read"
    | "bucket-owner-read"
    | "bucket-owner-full-control"
    | "log-delivery-write";
  contentDisposition?: string;
}

export interface StoragePresignOptions {
  expiresIn?: number;
  method?: "GET" | "PUT" | "DELETE" | "HEAD";
  contentType?: string;
  acl?: StoragePutOptions["acl"];
  contentDisposition?: string;
}

export interface StorageListOptions {
  limit?: number;
  cursor?: string;
}

export interface StorageListResult {
  keys: string[];
  cursor?: string;
}

export interface DexStorage {
  put(key: string, data: StorageData, opts?: StoragePutOptions): Promise<void>;
  putStream?(
    key: string,
    stream: ReadableStream<Uint8Array>,
    opts?: StoragePutOptions,
  ): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  getStream?(key: string): Promise<ReadableStream<Uint8Array> | null>;
  getText(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  list(prefix?: string): Promise<string[]>;
  list(
    prefix: string | undefined,
    opts: StorageListOptions,
  ): Promise<string[] | StorageListResult>;
  presign?(key: string, opts?: StoragePresignOptions): string | Promise<string>;
}

export interface DexStreamingStorage extends DexStorage {
  putStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    opts?: StoragePutOptions,
  ): Promise<void>;
  getStream(key: string): Promise<ReadableStream<Uint8Array> | null>;
  list(prefix?: string): Promise<string[]>;
  list(
    prefix: string | undefined,
    opts: StorageListOptions,
  ): Promise<StorageListResult>;
}
