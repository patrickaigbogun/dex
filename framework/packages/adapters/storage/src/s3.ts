import { S3Client, type S3FilePresignOptions, type S3Options } from "bun";
import type {
  DexStorage,
  StorageData,
  StoragePresignOptions,
  StoragePutOptions,
} from "./types.ts";

export interface S3StorageConfig {
  bucket?: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  region?: string;
  virtualHostedStyle?: boolean;
}

function buildS3Options(cfg: S3StorageConfig): S3Options {
  const bucket = cfg.bucket ?? Bun.env.S3_BUCKET;
  const endpoint = cfg.endpoint ?? Bun.env.S3_ENDPOINT;
  const accessKeyId = cfg.accessKeyId ?? Bun.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = cfg.secretAccessKey ?? Bun.env.S3_SECRET_ACCESS_KEY;
  const sessionToken = cfg.sessionToken ?? Bun.env.S3_SESSION_TOKEN;
  const region = cfg.region ?? Bun.env.S3_REGION;

  if (!bucket && !cfg.virtualHostedStyle) {
    throw new Error(
      "Missing S3 bucket: set S3_BUCKET or pass { bucket } to createS3Storage()",
    );
  }

  const opts: S3Options = {};
  if (bucket !== undefined) opts.bucket = bucket;
  if (endpoint !== undefined) opts.endpoint = endpoint;
  if (accessKeyId !== undefined) opts.accessKeyId = accessKeyId;
  if (secretAccessKey !== undefined) opts.secretAccessKey = secretAccessKey;
  if (sessionToken !== undefined) opts.sessionToken = sessionToken;
  if (region !== undefined) opts.region = region;
  if (cfg.virtualHostedStyle !== undefined) {
    opts.virtualHostedStyle = cfg.virtualHostedStyle;
  }
  return opts;
}

function isS3NotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    code?: unknown;
    name?: unknown;
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
  };
  if (
    e.code === "NoSuchKey" ||
    e.code === "NotFound" ||
    e.code === "ENOENT" ||
    e.name === "NoSuchKey" ||
    e.status === 404 ||
    e.statusCode === 404
  ) {
    return true;
  }
  if (typeof e.message === "string") {
    return /\b(NoSuchKey|NotFound|404)\b/i.test(e.message);
  }
  return false;
}

async function readOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (isS3NotFoundError(err)) {
      return null;
    }
    throw err;
  }
}

/**
 * Creates an S3-compatible storage driver backed by Bun's native S3Client.
 * Environment variables are resolved lazily on first operation.
 */
export function createS3Storage(cfg: S3StorageConfig = {}): DexStorage {
  let client: S3Client | null = null;

  const getClient = (): S3Client => {
    if (!client) {
      client = new S3Client(buildS3Options(cfg));
    }
    return client;
  };

  return {
    async put(
      key: string,
      data: StorageData,
      opts?: StoragePutOptions,
    ): Promise<void> {
      const writeOpts: S3Options = {};
      if (opts?.contentType !== undefined) writeOpts.type = opts.contentType;
      if (opts?.acl !== undefined) writeOpts.acl = opts.acl;
      if (opts?.contentDisposition !== undefined) {
        writeOpts.contentDisposition = opts.contentDisposition;
      }
      await getClient().write(key, data, writeOpts);
    },

    async get(key: string): Promise<Uint8Array | null> {
      return await readOrNull(() => getClient().file(key).bytes());
    },

    async getText(key: string): Promise<string | null> {
      return await readOrNull(() => getClient().file(key).text());
    },

    async delete(key: string): Promise<void> {
      await getClient().delete(key);
    },

    async exists(key: string): Promise<boolean> {
      return await getClient().exists(key);
    },

    async list(prefix?: string): Promise<string[]> {
      const s3 = getClient();
      const keys: string[] = [];
      let continuationToken: string | undefined;

      do {
        const res = await s3.list({
          ...(prefix !== undefined ? { prefix } : {}),
          ...(continuationToken !== undefined ? { continuationToken } : {}),
        });
        for (const item of res.contents ?? []) {
          keys.push(item.key);
        }
        continuationToken = res.isTruncated ? res.nextContinuationToken : undefined;
      } while (continuationToken);

      return keys;
    },

    presign(key: string, opts?: StoragePresignOptions): string {
      const presignOpts: S3FilePresignOptions = {};
      if (opts?.expiresIn !== undefined) presignOpts.expiresIn = opts.expiresIn;
      if (opts?.method !== undefined) presignOpts.method = opts.method;
      if (opts?.contentType !== undefined) presignOpts.type = opts.contentType;
      if (opts?.acl !== undefined) presignOpts.acl = opts.acl;
      if (opts?.contentDisposition !== undefined) {
        presignOpts.contentDisposition = opts.contentDisposition;
      }
      return getClient().presign(key, presignOpts);
    },
  };
}
