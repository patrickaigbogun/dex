export interface QueueJobOptions {
  delayMs?: number;
  attempts?: number;
  backoffMs?: number;
  jobId?: string;
  priority?: number;
  removeOnComplete?: boolean | number;
  removeOnFail?: boolean | number;
}

export interface QueueProcessorOptions {
  concurrency?: number;
}

export interface QueueJob<T = unknown> {
  id?: string;
  name: string;
  data: T;
  attemptsMade?: number;
}

export type QueueProcessor<T = unknown> = (
  job: QueueJob<T>,
) => Promise<unknown> | unknown;

export interface QueueJobRef {
  id?: string;
  name?: string;
}

export interface DexQueueDriver {
  enqueue<T = unknown>(
    queueName: string,
    jobName: string,
    payload: T,
    opts?: QueueJobOptions,
  ): Promise<QueueJobRef | void>;
  registerProcessor<T = unknown>(
    queueName: string,
    procName: string,
    fn: QueueProcessor<T>,
    opts?: QueueProcessorOptions,
  ): Promise<void> | void;
  start?(): Promise<void> | void;
  close(): Promise<void>;
}
