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

export interface DexStorage {
  put(key: string, data: StorageData, opts?: StoragePutOptions): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  getText(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  list(prefix?: string): Promise<string[]>;
  presign?(key: string, opts?: StoragePresignOptions): string | Promise<string>;
}
