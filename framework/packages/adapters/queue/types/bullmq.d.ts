import type { DexQueueDriver, QueueJobOptions } from "./types.ts";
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
    onError?: (err: Error, context: {
        source: "queue" | "worker";
        queueName: string;
    }) => void;
}
export declare function parseRedisUrl(rawUrl: string): BullMQConnectionOptions;
export declare function resolveBullMQConnection(cfg?: Pick<BullMQDriverConfig, "url" | "connection">): BullMQConnectionOptions;
/**
 * Creates a BullMQ-backed DexQueueDriver.
 * Lazily imports 'bullmq' and resolves REDIS_URL on first queue operation.
 */
export declare function createBullMQDriver(cfg?: BullMQDriverConfig): DexQueueDriver;
