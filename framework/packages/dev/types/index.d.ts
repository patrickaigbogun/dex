export * from './tasks';
export * from './deploy';
/**
 * Spawned process metadata for a managed task.
 */
export type Spawned = {
    name: string;
    proc: ReturnType<typeof Bun.spawn>;
};
/**
 * Options for `spawnGroup`.
 */
export type SpawnGroupOptions = {
    /** Optional callback invoked instead of `process.exit(code)` when the group shuts down. */
    onShutdown?: (code: number) => void | Promise<void>;
    /** Milliseconds to wait after `SIGTERM` before escalating to `SIGKILL` (default: 5000). */
    killTimeoutMs?: number;
};
/**
 * Spawn a set of tasks and terminate the group if any exits non-zero.
 */
export declare function spawnGroup(tasks: Array<{
    name: string;
    cmd: string[];
}>, opts?: SpawnGroupOptions): {
    shutdown: (code?: number) => Promise<void>;
    processes: Spawned[];
};
