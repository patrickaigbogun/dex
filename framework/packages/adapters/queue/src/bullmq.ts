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
  maxRetriesPerRequest?: number | null;
}

export interface BullMQDriverConfig {
  url?: string | (() => string | undefined);
  connection?: BullMQConnectionOptions;
  defaultJobOptions?: QueueJobOptions;
  /** Automatically start workers after registration turn (default true; set false to require explicit start()). */
  autorun?: boolean;
  /** Optional error callback for Queue and Worker error events. */
  onError?: (
    err: Error,
    context: { source: "queue" | "worker"; queueName: string },
  ) => void;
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
  on?(event: string, listener: (err: unknown) => void): unknown;
  close(): Promise<void>;
}

interface BullMQWorkerLike {
  run?(): Promise<void>;
  on?(event: string, listener: (err: unknown) => void): unknown;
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
    opts: {
      connection: BullMQConnectionOptions;
      concurrency?: number;
      autorun?: boolean;
    },
  ) => BullMQWorkerLike;
}

export function parseRedisUrl(rawUrl: string): BullMQConnectionOptions {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    throw new Error(
      `Invalid Redis URL scheme "${parsed.protocol}": expected "redis:" or "rediss:"`,
    );
  }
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

interface WorkerEntry {
  worker: BullMQWorkerLike;
  processors: Map<string, QueueProcessor<unknown>>;
  concurrency: number | undefined;
  started: boolean;
  startTimer: ReturnType<typeof setTimeout> | null;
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
  let closing = false;
  let closed = false;
  let closePromise: Promise<void> | null = null;

  const queues = new Map<string, BullMQQueueLike>();
  const workers = new Map<string, WorkerEntry>();

  const assertOpen = () => {
    if (closing || closed) {
      throw new Error("Queue driver is closed");
    }
  };

  const makeErrorListener =
    (source: "queue" | "worker", queueName: string) => (err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err));
      if (cfg.onError) {
        cfg.onError(error, { source, queueName });
      } else {
        console.error(`[dex-queue:${source}:${queueName}]`, error);
      }
    };

  const getBullMQ = (): Promise<BullMQModuleLike> => {
    assertOpen();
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

  const startWorker = (queueName: string, entry: WorkerEntry): void => {
    if (closing || closed || entry.started) return;
    if (entry.startTimer !== null) {
      clearTimeout(entry.startTimer);
      entry.startTimer = null;
    }
    entry.started = true;
    if (typeof entry.worker.run === "function") {
      void Promise.resolve(entry.worker.run()).catch(
        makeErrorListener("worker", queueName),
      );
    }
  };

  const getOrCreateQueue = async (
    queueName: string,
  ): Promise<BullMQQueueLike> => {
    assertOpen();
    const mod = await getBullMQ();
    assertOpen();
    const connection = getConnection();
    let queue = queues.get(queueName);
    if (!queue) {
      queue = new mod.Queue(queueName, {
        connection,
        ...(cfg.defaultJobOptions
          ? { defaultJobOptions: mapJobOptions(cfg.defaultJobOptions) }
          : {}),
      });
      queue.on?.("error", makeErrorListener("queue", queueName));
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
      assertOpen();
      const job = await queue.add(jobName, payload, mapJobOptions(opts));
      return { id: job.id, name: job.name ?? jobName };
    },

    async registerProcessor<T = unknown>(
      queueName: string,
      procName: string,
      fn: QueueProcessor<T>,
      opts?: QueueProcessorOptions,
    ): Promise<void> {
      assertOpen();
      if (
        opts?.concurrency !== undefined &&
        (!Number.isInteger(opts.concurrency) || opts.concurrency < 1)
      ) {
        throw new Error(
          `Invalid concurrency "${String(opts.concurrency)}": must be a positive integer`,
        );
      }

      const mod = await getBullMQ();
      assertOpen();
      const connection = getConnection();

      let entry = workers.get(queueName);
      if (entry) {
        if (
          opts?.concurrency !== undefined &&
          opts.concurrency !== (entry.concurrency ?? 1)
        ) {
          throw new Error(
            `Conflicting concurrency (${opts.concurrency}) for queue "${queueName}": worker already registered with concurrency ${entry.concurrency ?? 1}`,
          );
        }
        entry.processors.set(procName, fn as QueueProcessor<unknown>);
        return;
      }

      const processors = new Map<string, QueueProcessor<unknown>>();
      processors.set(procName, fn as QueueProcessor<unknown>);

      const workerConnection: BullMQConnectionOptions = {
        ...connection,
        maxRetriesPerRequest:
          connection.maxRetriesPerRequest !== undefined
            ? connection.maxRetriesPerRequest
            : null,
      };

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
          connection: workerConnection,
          autorun: false,
          ...(opts?.concurrency !== undefined
            ? { concurrency: opts.concurrency }
            : {}),
        },
      );
      worker.on?.("error", makeErrorListener("worker", queueName));

      entry = {
        worker,
        processors,
        concurrency: opts?.concurrency,
        started: false,
        startTimer: null,
      };
      workers.set(queueName, entry);

      if (cfg.autorun !== false) {
        // Defer start to the next tick so multiple synchronous/await registrations
        // on the same queue all attach before the worker begins polling Redis.
        entry.startTimer = setTimeout(() => {
          if (entry) {
            entry.startTimer = null;
            startWorker(queueName, entry);
          }
        }, 0);
      }
    },

    start(): void {
      assertOpen();
      for (const [queueName, entry] of workers) {
        startWorker(queueName, entry);
      }
    },

    async close(): Promise<void> {
      if (closePromise) {
        return closePromise;
      }
      closing = true;
      closePromise = (async () => {
        const closings: Promise<void>[] = [];
        for (const entry of workers.values()) {
          if (entry.startTimer !== null) {
            clearTimeout(entry.startTimer);
            entry.startTimer = null;
          }
          closings.push(entry.worker.close());
        }
        for (const queue of queues.values()) {
          closings.push(queue.close());
        }
        const results = await Promise.allSettled(closings);
        workers.clear();
        queues.clear();
        closing = false;
        closed = true;

        const failures = results
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => r.reason);
        if (failures.length === 1) {
          throw failures[0];
        }
        if (failures.length > 1) {
          throw new AggregateError(
            failures,
            `Failed to close ${failures.length} BullMQ resources`,
          );
        }
      })();
      return closePromise;
    },
  };
}
