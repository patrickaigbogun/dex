import type {
  DexQueueDriver,
  QueueJob,
  QueueJobOptions,
  QueueJobRef,
  QueueProcessor,
  QueueProcessorOptions,
} from "./types.ts";

export interface BullMQConnectionOptions {
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: Record<string, unknown>;
}

export interface BullMQDriverConfig {
  url?: string | (() => string | undefined);
  connection?: BullMQConnectionOptions;
  defaultJobOptions?: QueueJobOptions;
}

interface BullMQJobLike {
  id?: string;
  name: string;
  data: unknown;
  attemptsMade?: number;
}

interface BullMQQueueLike {
  add(
    name: string,
    data: unknown,
    opts?: Record<string, unknown>,
  ): Promise<{ id?: string; name?: string }>;
  close(): Promise<void>;
}

interface BullMQWorkerLike {
  close(): Promise<void>;
}

interface BullMQModuleLike {
  Queue: new (
    name: string,
    opts: { connection: BullMQConnectionOptions; defaultJobOptions?: Record<string, unknown> },
  ) => BullMQQueueLike;
  Worker: new (
    name: string,
    processor: (job: BullMQJobLike) => Promise<unknown>,
    opts: { connection: BullMQConnectionOptions; concurrency?: number },
  ) => BullMQWorkerLike;
}

export function parseRedisUrl(rawUrl: string): BullMQConnectionOptions {
  const parsed = new URL(rawUrl);
  const rawHost = parsed.hostname || "127.0.0.1";
  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1)
      : rawHost;
  const conn: BullMQConnectionOptions = {
    host,
    port: parsed.port ? Number(parsed.port) : 6379,
  };
  if (parsed.username) conn.username = decodeURIComponent(parsed.username);
  if (parsed.password) conn.password = decodeURIComponent(parsed.password);
  if (parsed.pathname && parsed.pathname.length > 1) {
    const db = Number(parsed.pathname.slice(1));
    if (Number.isInteger(db) && db >= 0) {
      conn.db = db;
    }
  }
  if (parsed.protocol === "rediss:") {
    conn.tls = {};
  }
  return conn;
}

export function resolveBullMQConnection(
  cfg: Pick<BullMQDriverConfig, "url" | "connection"> = {},
): BullMQConnectionOptions {
  if (cfg.connection) {
    return cfg.connection;
  }
  const explicitUrl = typeof cfg.url === "function" ? cfg.url() : cfg.url;
  const url =
    typeof explicitUrl === "string" && explicitUrl.trim().length > 0
      ? explicitUrl
      : Bun.env.REDIS_URL;
  if (!url) {
    throw new Error(
      "Missing Redis URL for BullMQ: set REDIS_URL or pass { url } or { connection }",
    );
  }
  return parseRedisUrl(url);
}

function mapJobOptions(opts?: QueueJobOptions): Record<string, unknown> | undefined {
  if (!opts) return undefined;
  const mapped: Record<string, unknown> = {};
  if (opts.delayMs !== undefined) mapped.delay = opts.delayMs;
  if (opts.attempts !== undefined) mapped.attempts = opts.attempts;
  if (opts.backoffMs !== undefined) {
    mapped.backoff = { type: "exponential", delay: opts.backoffMs };
  }
  if (opts.jobId !== undefined) mapped.jobId = opts.jobId;
  if (opts.priority !== undefined) mapped.priority = opts.priority;
  if (opts.removeOnComplete !== undefined) {
    mapped.removeOnComplete = opts.removeOnComplete;
  }
  if (opts.removeOnFail !== undefined) {
    mapped.removeOnFail = opts.removeOnFail;
  }
  return mapped;
}

async function importBullMQ(): Promise<BullMQModuleLike> {
  const moduleName = "bullmq";
  try {
    return (await import(moduleName)) as unknown as BullMQModuleLike;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `BullMQ driver requires the 'bullmq' package. Run 'dex construct' to install it (${reason}).`,
    );
  }
}

/**
 * Creates a BullMQ-backed DexQueueDriver.
 * Lazily imports 'bullmq' and resolves REDIS_URL on first queue operation.
 */
export function createBullMQDriver(
  cfg: BullMQDriverConfig = {},
): DexQueueDriver {
  let bullmqPromise: Promise<BullMQModuleLike> | null = null;
  let resolvedConnection: BullMQConnectionOptions | null = null;

  const queues = new Map<string, BullMQQueueLike>();
  const workers = new Map<
    string,
    {
      worker: BullMQWorkerLike;
      processors: Map<string, QueueProcessor<unknown>>;
    }
  >();

  const getBullMQ = (): Promise<BullMQModuleLike> => {
    if (!bullmqPromise) {
      bullmqPromise = importBullMQ().catch((err) => {
        bullmqPromise = null;
        throw err;
      });
    }
    return bullmqPromise;
  };

  const getConnection = (): BullMQConnectionOptions => {
    if (resolvedConnection) return resolvedConnection;
    resolvedConnection = resolveBullMQConnection(cfg);
    return resolvedConnection;
  };

  const getOrCreateQueue = async (
    queueName: string,
  ): Promise<BullMQQueueLike> => {
    const mod = await getBullMQ();
    const connection = getConnection();
    let queue = queues.get(queueName);
    if (!queue) {
      queue = new mod.Queue(queueName, {
        connection,
        ...(cfg.defaultJobOptions
          ? { defaultJobOptions: mapJobOptions(cfg.defaultJobOptions) }
          : {}),
      });
      queues.set(queueName, queue);
    }
    return queue;
  };

  return {
    async enqueue<T = unknown>(
      queueName: string,
      jobName: string,
      payload: T,
      opts?: QueueJobOptions,
    ): Promise<QueueJobRef> {
      const queue = await getOrCreateQueue(queueName);
      const job = await queue.add(jobName, payload, mapJobOptions(opts));
      return { id: job.id, name: job.name ?? jobName };
    },

    async registerProcessor<T = unknown>(
      queueName: string,
      procName: string,
      fn: QueueProcessor<T>,
      opts?: QueueProcessorOptions,
    ): Promise<void> {
      const mod = await getBullMQ();
      const connection = getConnection();

      let entry = workers.get(queueName);
      if (!entry) {
        const processors = new Map<string, QueueProcessor<unknown>>();
        const worker = new mod.Worker(
          queueName,
          async (bullJob: BullMQJobLike) => {
            const handler =
              processors.get(bullJob.name) ?? processors.get("*");
            if (!handler) {
              throw new Error(
                `No processor registered for job "${bullJob.name}" on queue "${queueName}"`,
              );
            }
            const job: QueueJob = {
              id: bullJob.id,
              name: bullJob.name,
              data: bullJob.data,
              attemptsMade: bullJob.attemptsMade,
            };
            return await handler(job);
          },
          {
            connection,
            ...(opts?.concurrency !== undefined
              ? { concurrency: opts.concurrency }
              : {}),
          },
        );
        entry = { worker, processors };
        workers.set(queueName, entry);
      }

      entry.processors.set(procName, fn as QueueProcessor<unknown>);
    },

    async close(): Promise<void> {
      const closings: Promise<void>[] = [];
      for (const entry of workers.values()) {
        closings.push(entry.worker.close());
      }
      for (const queue of queues.values()) {
        closings.push(queue.close());
      }
      workers.clear();
      queues.clear();
      await Promise.all(closings);
    },
  };
}
