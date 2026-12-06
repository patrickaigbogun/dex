import { S3Client, type S3FilePresignOptions, type S3Options } from "bun";
import type {
  DexStreamingStorage,
  StorageData,
  StorageListOptions,
  StorageListResult,
  StoragePresignOptions,
  StoragePutOptions,
} from "./types.ts";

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

const MAX_PRESIGN_EXPIRES_IN_SECONDS = 604800; // 7 days (AWS SigV4 max)

function validateS3Key(key: string): string {
  if (typeof key !== "string" || key.length === 0) {
    throw new Error("Invalid S3 storage key: key must not be empty");
  }
  if (key.startsWith("/")) {
    throw new Error(`Invalid S3 storage key "${key}": leading slash is not allowed`);
  }
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    throw new Error(
      `Invalid S3 storage key "${key}": control characters are not allowed`,
    );
  }
  return key;
}

function validateS3Prefix(prefix: string): string {
  if (prefix === "") {
    return "";
  }
  if (prefix.startsWith("/")) {
    throw new Error(
      `Invalid S3 storage prefix "${prefix}": leading slash is not allowed`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(prefix)) {
    throw new Error(
      `Invalid S3 storage prefix "${prefix}": control characters are not allowed`,
    );
  }
  return prefix;
}

function resolveCredentialValue(
  value: string | (() => string | undefined) | undefined,
  fromProvider: string | undefined,
  envKey: string,
): string | undefined {
  if (fromProvider !== undefined) {
    return fromProvider;
  }
  const explicit = typeof value === "function" ? value() : value;
  if (explicit !== undefined) {
    return explicit;
  }
  return Bun.env[envKey];
}

function buildS3OptionsFromCreds(
  cfg: S3StorageConfig,
  creds?: S3Credentials,
): S3Options {
  const bucket = cfg.bucket ?? Bun.env.S3_BUCKET;
  const endpoint = cfg.endpoint ?? Bun.env.S3_ENDPOINT;
  const accessKeyId = resolveCredentialValue(
    cfg.accessKeyId,
    creds?.accessKeyId,
    "S3_ACCESS_KEY_ID",
  );
  const secretAccessKey = resolveCredentialValue(
    cfg.secretAccessKey,
    creds?.secretAccessKey,
    "S3_SECRET_ACCESS_KEY",
  );
  const sessionToken = resolveCredentialValue(
    cfg.sessionToken,
    creds?.sessionToken,
    "S3_SESSION_TOKEN",
  );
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

function s3OptionsEqual(a: S3Options | null, b: S3Options): boolean {
  if (!a) return false;
  return (
    a.bucket === b.bucket &&
    a.endpoint === b.endpoint &&
    a.accessKeyId === b.accessKeyId &&
    a.secretAccessKey === b.secretAccessKey &&
    a.sessionToken === b.sessionToken &&
    a.region === b.region &&
    a.virtualHostedStyle === b.virtualHostedStyle
  );
}

function isS3NotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    code?: unknown;
    name?: unknown;
    status?: unknown;
    statusCode?: unknown;
    $metadata?: { httpStatusCode?: unknown };
    response?: { status?: unknown };
  };
  return (
    e.code === "NoSuchKey" ||
    e.code === "NotFound" ||
    e.code === "ENOENT" ||
    e.name === "NoSuchKey" ||
    e.name === "NotFound" ||
    e.status === 404 ||
    e.statusCode === 404 ||
    e.$metadata?.httpStatusCode === 404 ||
    e.response?.status === 404
  );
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

function buildWriteOptions(opts?: StoragePutOptions): S3Options {
  const writeOpts: S3Options = {};
  if (opts?.contentType !== undefined) writeOpts.type = opts.contentType;
  if (opts?.acl !== undefined) writeOpts.acl = opts.acl;
  if (opts?.contentDisposition !== undefined) {
    writeOpts.contentDisposition = opts.contentDisposition;
  }
  return writeOpts;
}

function validatePresignOptions(opts?: StoragePresignOptions): S3FilePresignOptions {
  const presignOpts: S3FilePresignOptions = {};
  if (opts?.expiresIn !== undefined) {
    if (
      typeof opts.expiresIn !== "number" ||
      !Number.isInteger(opts.expiresIn) ||
      opts.expiresIn < 1 ||
      opts.expiresIn > MAX_PRESIGN_EXPIRES_IN_SECONDS
    ) {
      throw new Error(
        `Invalid presign expiresIn "${String(opts.expiresIn)}": expected an integer between 1 and ${MAX_PRESIGN_EXPIRES_IN_SECONDS} seconds`,
      );
    }
    presignOpts.expiresIn = opts.expiresIn;
  }
  if (opts?.method !== undefined) presignOpts.method = opts.method;
  if (opts?.contentType !== undefined) presignOpts.type = opts.contentType;
  if (opts?.acl !== undefined) presignOpts.acl = opts.acl;
  if (opts?.contentDisposition !== undefined) {
    presignOpts.contentDisposition = opts.contentDisposition;
  }
  return presignOpts;
}

/**
 * Creates an S3-compatible storage driver backed by Bun's native S3Client.
 * Environment variables and dynamic credentials are resolved lazily.
 */
export function createS3Storage(cfg: S3StorageConfig = {}): DexStreamingStorage {
  let client: S3Client | null = null;
  let cachedOpts: S3Options | null = null;

  const clientForOptions = (opts: S3Options): S3Client => {
    if (!client || !s3OptionsEqual(cachedOpts, opts)) {
      cachedOpts = opts;
      client = new S3Client(opts);
    }
    return client;
  };

  const getClientOrPromise = (): S3Client | Promise<S3Client> => {
    if (cfg.credentials) {
      const maybeCreds = cfg.credentials();
      if (
        maybeCreds &&
        typeof (maybeCreds as Promise<S3Credentials>).then === "function"
      ) {
        return (maybeCreds as Promise<S3Credentials>).then((creds) =>
          clientForOptions(buildS3OptionsFromCreds(cfg, creds)),
        );
      }
      return clientForOptions(
        buildS3OptionsFromCreds(cfg, maybeCreds as S3Credentials),
      );
    }
    return clientForOptions(buildS3OptionsFromCreds(cfg));
  };

  const getClientAsync = async (): Promise<S3Client> => {
    return await getClientOrPromise();
  };

  async function list(prefix?: string): Promise<string[]>;
  async function list(
    prefix: string | undefined,
    opts: StorageListOptions,
  ): Promise<StorageListResult>;
  async function list(
    prefix?: string,
    opts?: StorageListOptions,
  ): Promise<string[] | StorageListResult> {
    if (prefix !== undefined) {
      validateS3Prefix(prefix);
    }

    const s3 = await getClientAsync();

    if (opts !== undefined) {
      if (
        opts.limit !== undefined &&
        (!Number.isInteger(opts.limit) || opts.limit <= 0)
      ) {
        throw new Error(`Invalid list limit: ${String(opts.limit)}`);
      }
      const res = await s3.list({
        ...(prefix !== undefined ? { prefix } : {}),
        ...(opts.limit !== undefined ? { maxKeys: opts.limit } : {}),
        ...(opts.cursor !== undefined ? { continuationToken: opts.cursor } : {}),
      });
      const keys = (res.contents ?? []).map((item) => item.key);
      return res.isTruncated && res.nextContinuationToken
        ? { keys, cursor: res.nextContinuationToken }
        : { keys };
    }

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
  }

  return {
    async put(
      key: string,
      data: StorageData,
      opts?: StoragePutOptions,
    ): Promise<void> {
      validateS3Key(key);
      const s3 = await getClientAsync();
      await s3.write(key, data, buildWriteOptions(opts));
    },

    async putStream(
      key: string,
      stream: ReadableStream<Uint8Array>,
      opts?: StoragePutOptions,
    ): Promise<void> {
      validateS3Key(key);
      const s3 = await getClientAsync();
      const writer = s3.file(key).writer(buildWriteOptions(opts));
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
        throw err;
      }
    },

    async get(key: string): Promise<Uint8Array | null> {
      validateS3Key(key);
      const s3 = await getClientAsync();
      return await readOrNull(() => s3.file(key).bytes());
    },

    async getStream(key: string): Promise<ReadableStream<Uint8Array> | null> {
      validateS3Key(key);
      const s3 = await getClientAsync();
      const source = s3.file(key).stream();
      const reader = source.getReader();

      let first: Awaited<ReturnType<typeof reader.read>>;
      try {
        first = await reader.read();
      } catch (err) {
        if (isS3NotFoundError(err)) {
          return null;
        }
        throw err;
      }

      if (first.done) {
        reader.releaseLock();
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        });
      }

      const firstChunk = first.value;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(firstChunk);
        },
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              controller.close();
            } else {
              controller.enqueue(value);
            }
          } catch (err) {
            controller.error(err);
          }
        },
        async cancel(reason) {
          await reader.cancel(reason);
        },
      });
    },

    async getText(key: string): Promise<string | null> {
      validateS3Key(key);
      const s3 = await getClientAsync();
      return await readOrNull(() => s3.file(key).text());
    },

    async delete(key: string): Promise<void> {
      validateS3Key(key);
      const s3 = await getClientAsync();
      await s3.delete(key);
    },

    async exists(key: string): Promise<boolean> {
      validateS3Key(key);
      const s3 = await getClientAsync();
      return await s3.exists(key);
    },

    list,

    presign(key: string, opts?: StoragePresignOptions): string | Promise<string> {
      validateS3Key(key);
      const presignOpts = validatePresignOptions(opts);
      const clientOrPromise = getClientOrPromise();
      if (
        clientOrPromise &&
        typeof (clientOrPromise as Promise<S3Client>).then === "function"
      ) {
        return (clientOrPromise as Promise<S3Client>).then((s3) =>
          s3.presign(key, presignOpts),
        );
      }
      return (clientOrPromise as S3Client).presign(key, presignOpts);
    },
  };
}
