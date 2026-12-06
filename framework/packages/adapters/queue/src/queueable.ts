import type {
  DexQueueDriver,
  QueueJobOptions,
  QueueJobRef,
  QueueProcessor,
  QueueProcessorOptions,
} from "./types.ts";

/**
 * High-level queue wrapper delegating enqueue, processor registration,
 * and lifecycle management to any DexQueueDriver.
 */
export class Queueable {
  readonly driver: DexQueueDriver;
  readonly defaultQueue: string;

  constructor(driver: DexQueueDriver, defaultQueue = "default") {
    this.driver = driver;
    this.defaultQueue = defaultQueue;
  }

  enqueue<T = unknown>(
    queueName: string,
    jobName: string,
    payload: T,
    opts?: QueueJobOptions,
  ): Promise<QueueJobRef | void> {
    return this.driver.enqueue(queueName, jobName, payload, opts);
  }

  dispatch<T = unknown>(
    jobName: string,
    payload: T,
    opts?: QueueJobOptions & { queue?: string },
  ): Promise<QueueJobRef | void> {
    const queueName = opts?.queue ?? this.defaultQueue;
    return this.driver.enqueue(queueName, jobName, payload, opts);
  }

  registerProcessor<T = unknown>(
    queueName: string,
    procName: string,
    fn: QueueProcessor<T>,
    opts?: QueueProcessorOptions,
  ): Promise<void> | void {
    return this.driver.registerProcessor(queueName, procName, fn, opts);
  }

  start(): Promise<void> | void {
    return this.driver.start?.();
  }

  close(): Promise<void> {
    return this.driver.close();
  }
}
