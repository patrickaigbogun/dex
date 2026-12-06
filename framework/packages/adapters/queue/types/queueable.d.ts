import type { DexQueueDriver, QueueJobOptions, QueueJobRef, QueueProcessor, QueueProcessorOptions } from "./types.ts";
/**
 * High-level queue wrapper delegating enqueue, processor registration,
 * and lifecycle management to any DexQueueDriver.
 */
export declare class Queueable {
    readonly driver: DexQueueDriver;
    readonly defaultQueue: string;
    constructor(driver: DexQueueDriver, defaultQueue?: string);
    enqueue<T = unknown>(queueName: string, jobName: string, payload: T, opts?: QueueJobOptions): Promise<QueueJobRef | void>;
    dispatch<T = unknown>(jobName: string, payload: T, opts?: QueueJobOptions & {
        queue?: string;
    }): Promise<QueueJobRef | void>;
    registerProcessor<T = unknown>(queueName: string, procName: string, fn: QueueProcessor<T>, opts?: QueueProcessorOptions): Promise<void> | void;
    start(): Promise<void> | void;
    close(): Promise<void>;
}
