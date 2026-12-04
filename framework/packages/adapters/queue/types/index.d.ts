import { type BullMQDriverConfig } from "./bullmq.ts";
import { Queueable } from "./queueable.ts";
import type { DexQueueDriver } from "./types.ts";
export { createBullMQDriver, type BullMQConnectionOptions, type BullMQDriverConfig, } from "./bullmq.ts";
export { Queueable } from "./queueable.ts";
export type { DexQueueDriver, QueueJob, QueueJobOptions, QueueJobRef, QueueProcessor, QueueProcessorOptions, } from "./types.ts";
export type QueueAdapterConfig = ({
    driver?: "bullmq";
    defaultQueue?: string;
} & BullMQDriverConfig) | {
    provider: DexQueueDriver;
    defaultQueue?: string;
};
/**
 * Creates a Queueable instance backed by BullMQ or a custom DexQueueDriver.
 */
export declare function createQueue(cfg?: QueueAdapterConfig): Queueable;
