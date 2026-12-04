import type { DexQueueDriver, QueueJobOptions } from "./types.ts";
export interface BullMQConnectionOptions {
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    db?: number;
    tls?: Record<string, unknown>;
}
export interface BullMQDriverConfig {
    url?: string;
    connection?: BullMQConnectionOptions;
    defaultJobOptions?: QueueJobOptions;
}
/**
 * Creates a BullMQ-backed DexQueueDriver.
 * Lazily imports 'bullmq' and resolves REDIS_URL on first queue operation.
 */
export declare function createBullMQDriver(cfg?: BullMQDriverConfig): DexQueueDriver;
