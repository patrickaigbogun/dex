import { describe, expect, test } from "bun:test";
import {
  parseRedisUrl,
  resolveBullMQConnection,
} from "../src/bullmq.ts";
import {
  createBullMQDriver,
  createQueue,
  Queueable,
  type DexQueueDriver,
  type QueueJob,
  type QueueJobOptions,
  type QueueProcessor,
  type QueueProcessorOptions,
} from "../src/index.ts";

function createTestQueueDriver(): DexQueueDriver & {
  closed: boolean;
  drain(): Promise<void>;
  errors: Error[];
} {
  let seq = 0;
  let closed = false;
  const errors: Error[] = [];
  const queues = new Map<string, QueueJob[]>();
  const processors = new Map<
    string,
    {
      concurrency: number;
      active: number;
      handlers: Map<string, QueueProcessor<unknown>>;
    }
  >();
  const inflight = new Set<Promise<unknown>>();

  const pump = (queueName: string) => {
    if (closed) return;
    const proc = processors.get(queueName);
    const pending = queues.get(queueName);
    if (!proc || !pending) return;

    while (proc.active < proc.concurrency && pending.length > 0) {
      const idx = pending.findIndex(
        (j) => proc.handlers.has(j.name) || proc.handlers.has("*"),
      );
      if (idx === -1) break;

      const [job] = pending.splice(idx, 1);
      const handler =
        proc.handlers.get(job!.name) ?? proc.handlers.get("*")!;
      proc.active++;

      const task = Promise.resolve()
        .then(() => handler(job!))
        .catch((err) => {
          errors.push(err instanceof Error ? err : new Error(String(err)));
        })
        .finally(() => {
          proc.active--;
          inflight.delete(task);
          pump(queueName);
        });

      inflight.add(task);
    }
  };

  return {
    get closed() {
      return closed;
    },
    errors,
    async enqueue<T = unknown>(
      queueName: string,
      jobName: string,
      payload: T,
      opts?: QueueJobOptions,
    ) {
      if (closed) throw new Error("Queue driver is closed");
      const id = opts?.jobId ?? `job_${++seq}`;
      const list = queues.get(queueName) ?? [];
      list.push({ id, name: jobName, data: payload, attemptsMade: 0 });
      queues.set(queueName, list);
      pump(queueName);
      return { id, name: jobName };
    },
    registerProcessor<T = unknown>(
      queueName: string,
      procName: string,
      fn: QueueProcessor<T>,
      opts?: QueueProcessorOptions,
    ) {
      if (closed) throw new Error("Queue driver is closed");
      let proc = processors.get(queueName);
      if (!proc) {
        proc = {
          concurrency: opts?.concurrency ?? 1,
          active: 0,
          handlers: new Map(),
        };
        processors.set(queueName, proc);
      } else if (opts?.concurrency !== undefined) {
        proc.concurrency = opts.concurrency;
      }
      proc.handlers.set(procName, fn as QueueProcessor<unknown>);
      pump(queueName);
    },
    async drain() {
      while (inflight.size > 0) {
        await Promise.all(Array.from(inflight));
      }
    },
    async close() {
      closed = true;
      await this.drain();
    },
  };
}

describe("@dex/adapter-queue", () => {
  describe("Queueable with custom DexQueueDriver", () => {
    test("enqueues jobs, runs registered processors, and supports close()", async () => {
      const driver = createTestQueueDriver();
      const queue = new Queueable(driver, "emails");
      const processed: Array<{ id?: string; name: string; data: unknown }> = [];

      await queue.registerProcessor<{ to: string }>(
        "emails",
        "welcome",
        async (job) => {
          processed.push({ id: job.id, name: job.name, data: job.data });
        },
      );

      const ref1 = await queue.enqueue("emails", "welcome", {
        to: "a@dex.test",
      });
      const ref2 = await queue.dispatch("welcome", { to: "b@dex.test" });

      await driver.drain();

      expect(ref1).toEqual({ id: "job_1", name: "welcome" });
      expect(ref2).toEqual({ id: "job_2", name: "welcome" });
      expect(processed).toEqual([
        { id: "job_1", name: "welcome", data: { to: "a@dex.test" } },
        { id: "job_2", name: "welcome", data: { to: "b@dex.test" } },
      ]);

      await queue.close();
      expect(driver.closed).toBe(true);
      await expect(
        queue.enqueue("emails", "welcome", { to: "c@dex.test" }),
      ).rejects.toThrow(/closed/i);
    });

    test("respects processor concurrency limits", async () => {
      const driver = createTestQueueDriver();
      const queue = createQueue({ provider: driver });

      let active = 0;
      let maxObserved = 0;
      let completed = 0;

      await queue.registerProcessor<{ n: number }>(
        "jobs",
        "work",
        async () => {
          active++;
          maxObserved = Math.max(maxObserved, active);
          await Bun.sleep(15);
          active--;
          completed++;
        },
        { concurrency: 2 },
      );

      await Promise.all([
        queue.enqueue("jobs", "work", { n: 1 }),
        queue.enqueue("jobs", "work", { n: 2 }),
        queue.enqueue("jobs", "work", { n: 3 }),
        queue.enqueue("jobs", "work", { n: 4 }),
        queue.enqueue("jobs", "work", { n: 5 }),
      ]);

      await driver.drain();
      expect(completed).toBe(5);
      expect(maxObserved).toBe(2);
      await queue.close();
    });

    test("propagates errors from processor and driver", async () => {
      const driver = createTestQueueDriver();
      const queue = new Queueable(driver);

      await queue.registerProcessor("tasks", "fail", async () => {
        throw new Error("Processor boom");
      });

      await queue.enqueue("tasks", "fail", { x: 1 });
      await driver.drain();
      expect(driver.errors).toHaveLength(1);
      expect(driver.errors[0]!.message).toBe("Processor boom");

      const failingDriver: DexQueueDriver = {
        async enqueue() {
          throw new Error("Enqueue failed");
        },
        registerProcessor() {
          throw new Error("Register failed");
        },
        async close() {},
      };

      const failingQueue = new Queueable(failingDriver);
      await expect(
        failingQueue.enqueue("tasks", "x", {}),
      ).rejects.toThrow("Enqueue failed");
      expect(() =>
        failingQueue.registerProcessor("tasks", "x", () => {}),
      ).toThrow("Register failed");
    });
  });

  describe("BullMQ driver", () => {
    test("throws clear 'Run dex construct' error when bullmq is not installed", async () => {
      const driver = createBullMQDriver();
      const queue = createQueue({ driver: "bullmq" });

      await expect(
        driver.enqueue("default", "send", { ok: true }),
      ).rejects.toThrow(/Run 'dex construct'/);

      await expect(
        queue.registerProcessor("default", "send", async () => {}),
      ).rejects.toThrow(/Run 'dex construct'/);

      await expect(queue.close()).resolves.toBeUndefined();
    });

    test("supports url getter function and strips IPv6 brackets in parseRedisUrl", () => {
      const ipv6Conn = parseRedisUrl("redis://user:pass@[::1]:6379/2");
      expect(ipv6Conn).toEqual({
        host: "::1",
        port: 6379,
        username: "user",
        password: "pass",
        db: 2,
      });

      const redissIpv6 = parseRedisUrl("rediss://[::1]:6380");
      expect(redissIpv6).toEqual({
        host: "::1",
        port: 6380,
        tls: {},
      });

      let dynamicUrl: string | undefined;
      const cfg = { url: () => dynamicUrl };
      const q = createQueue({ driver: "bullmq", ...cfg });
      expect(q).toBeInstanceOf(Queueable);

      dynamicUrl = "redis://[::1]:6379";
      expect(resolveBullMQConnection(cfg)).toEqual({
        host: "::1",
        port: 6379,
      });
    });
  });
});
