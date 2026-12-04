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
    url?: string | (() => string | undefined);
    connection?: BullMQConnectionOptions;
    defaultJobOptions?: QueueJobOptions;
}
export declare function parseRedisUrl(rawUrl: string): BullMQConnectionOptions;
export declare function resolveBullMQConnection(cfg?: Pick<BullMQDriverConfig, "url" | "connection">): BullMQConnectionOptions;
/**
 * Creates a BullMQ-backed DexQueueDriver.
 * Lazily imports 'bullmq' and resolves REDIS_URL on first queue operation.
 */
export declare function createBullMQDriver(cfg?: BullMQDriverConfig): DexQueueDriver;
