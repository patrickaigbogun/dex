import { describe, expect, mock, test } from "bun:test";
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

    test("routes unmatched jobs to wildcard '*' processor, prefers exact match, and propagates dispatch/async register/close errors", async () => {
      const driver = createTestQueueDriver();
      const queue = new Queueable(driver, "events");
      const handled: Array<{ via: string; name: string; data: unknown }> = [];

      await queue.registerProcessor("events", "*", async (job) => {
        if (job.name === "explode") {
          throw new Error(`wildcard boom: ${job.name}`);
        }
        handled.push({ via: "wildcard", name: job.name, data: job.data });
      });

      await queue.registerProcessor("events", "order.paid", async (job) => {
        handled.push({ via: "exact", name: job.name, data: job.data });
      });

      await queue.dispatch("user.created", { id: 1 });
      await queue.dispatch("order.paid", { id: 2 });
      await queue.dispatch("explode", { id: 3 });
      await queue.dispatch("audit.log", { id: 4 }, { queue: "audit" });

      await driver.drain();

      expect(handled).toEqual([
        { via: "wildcard", name: "user.created", data: { id: 1 } },
        { via: "exact", name: "order.paid", data: { id: 2 } },
      ]);
      expect(driver.errors).toHaveLength(1);
      expect(driver.errors[0]!.message).toBe("wildcard boom: explode");

      const errorDriver: DexQueueDriver = {
        async enqueue() {
          throw new Error("Dispatch rejected");
        },
        async registerProcessor() {
          throw new Error("Async register rejected");
        },
        async close() {
          throw new Error("Close rejected");
        },
      };

      const errQueue = new Queueable(errorDriver, "primary");
      await expect(errQueue.dispatch("job", { a: 1 })).rejects.toThrow(
        "Dispatch rejected",
      );
      await expect(
        errQueue.registerProcessor("primary", "*", async () => {}),
      ).rejects.toThrow("Async register rejected");
      await expect(errQueue.close()).rejects.toThrow("Close rejected");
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

    test("maps auth/db/IPv6 in parseRedisUrl and resolves connection object vs url getter and REDIS_URL fallback", () => {
      const savedRedisUrl = Bun.env.REDIS_URL;
      delete Bun.env.REDIS_URL;

      try {
        expect(
          parseRedisUrl("redis://admin:s%40cret@redis.internal:6381/5"),
        ).toEqual({
          host: "redis.internal",
          port: 6381,
          username: "admin",
          password: "s@cret",
          db: 5,
        });

        expect(parseRedisUrl("redis://:onlypass@localhost")).toEqual({
          host: "localhost",
          port: 6379,
          password: "onlypass",
        });

        expect(
          parseRedisUrl("rediss://svc:pw@[2001:db8::1]:6380/3"),
        ).toEqual({
          host: "2001:db8::1",
          port: 6380,
          username: "svc",
          password: "pw",
          db: 3,
          tls: {},
        });

        expect(parseRedisUrl("redis://localhost/invalid-db")).toEqual({
          host: "localhost",
          port: 6379,
        });

        // connection object takes precedence over url / url getter / REDIS_URL
        Bun.env.REDIS_URL = "redis://env-ignored:6379/9";
        expect(
          resolveBullMQConnection({
            connection: { host: "10.0.0.5", port: 6382, db: 1, tls: {} },
            url: () => "redis://getter-ignored:6379/4",
          }),
        ).toEqual({
          host: "10.0.0.5",
          port: 6382,
          db: 1,
          tls: {},
        });

        // empty/undefined url getter falls back to REDIS_URL, and throws when neither is set
        let dynamicUrl: string | undefined = "   ";
        expect(resolveBullMQConnection({ url: () => dynamicUrl })).toEqual({
          host: "env-ignored",
          port: 6379,
          db: 9,
        });

        dynamicUrl = "redis://dynamic:6383/7";
        expect(resolveBullMQConnection({ url: () => dynamicUrl })).toEqual({
          host: "dynamic",
          port: 6383,
          db: 7,
        });

        delete Bun.env.REDIS_URL;
        dynamicUrl = undefined;
        expect(() => resolveBullMQConnection({ url: () => dynamicUrl })).toThrow(
          /Missing Redis URL for BullMQ/i,
        );

        // createBullMQDriver accepts connection & defaultJobOptions lazily without throwing at creation
        const driverWithConn = createBullMQDriver({
          connection: { host: "127.0.0.1", port: 6379, db: 2 },
          defaultJobOptions: {
            attempts: 3,
            backoffMs: 250,
            removeOnComplete: true,
          },
        });
        expect(typeof driverWithConn.enqueue).toBe("function");
        expect(typeof driverWithConn.registerProcessor).toBe("function");
        expect(typeof driverWithConn.close).toBe("function");
      } finally {
        if (savedRedisUrl === undefined) {
          delete Bun.env.REDIS_URL;
        } else {
          Bun.env.REDIS_URL = savedRedisUrl;
        }
      }
    });

    test("parseRedisUrl rejects non-redis and non-rediss schemes", () => {
      for (const badUrl of [
        "http://localhost:6379",
        "https://localhost:6379",
        "postgres://user:pass@localhost:5432/db",
        "tcp://127.0.0.1:6379",
      ]) {
        expect(() => parseRedisUrl(badUrl)).toThrow(/Invalid Redis URL scheme/i);
      }
    });

    test("close() rejects post-close operations on BullMQ driver", async () => {
      const driver = createBullMQDriver({
        connection: { host: "127.0.0.1", port: 6379 },
      });
      await driver.close();

      await expect(
        driver.enqueue("default", "send", { ok: true }),
      ).rejects.toThrow(/Queue driver is closed/i);
      await expect(
        driver.registerProcessor("default", "send", async () => {}),
      ).rejects.toThrow(/Queue driver is closed/i);
      expect(() => driver.start?.()).toThrow(/Queue driver is closed/i);
    });

    test("defaults maxRetriesPerRequest to null on BullMQ worker connections and closes active resources cleanly", async () => {
      const queueCalls: Array<{ name: string; opts: any }> = [];
      const workerCalls: Array<{ name: string; opts: any }> = [];
      let queueClosed = 0;
      let workerClosed = 0;
      let workerRunCalls = 0;

      mock.module("bullmq", () => ({
        Queue: class MockQueue {
          constructor(name: string, opts: any) {
            queueCalls.push({ name, opts });
          }
          async add(name: string) {
            return { id: "m_1", name };
          }
          on() {
            return this;
          }
          async close() {
            queueClosed++;
          }
        },
        Worker: class MockWorker {
          constructor(name: string, _proc: any, opts: any) {
            workerCalls.push({ name, opts });
          }
          async run() {
            workerRunCalls++;
          }
          on() {
            return this;
          }
          async close() {
            workerClosed++;
          }
        },
      }));

      // Default connection from URL leaves maxRetriesPerRequest unset -> worker gets null
      const defaultDriver = createBullMQDriver({
        url: "redis://127.0.0.1:6379",
        autorun: false,
      });
      await defaultDriver.enqueue("jobs", "ping", { n: 1 });
      await defaultDriver.registerProcessor("jobs", "ping", async () => {});

      expect(queueCalls).toHaveLength(1);
      expect(queueCalls[0]!.opts.connection.maxRetriesPerRequest).toBeUndefined();
      expect(workerCalls).toHaveLength(1);
      expect(workerCalls[0]!.opts.connection.maxRetriesPerRequest).toBeNull();

      await defaultDriver.close();
      expect(queueClosed).toBe(1);
      expect(workerClosed).toBe(1);
      expect(workerRunCalls).toBe(0);

      // Post-close operations remain rejected after closing an active driver
      await expect(defaultDriver.enqueue("jobs", "ping", { n: 2 })).rejects.toThrow(
        /Queue driver is closed/i,
      );
      await expect(
        defaultDriver.registerProcessor("jobs", "ping", async () => {}),
      ).rejects.toThrow(/Queue driver is closed/i);
      expect(() => defaultDriver.start?.()).toThrow(/Queue driver is closed/i);

      // Explicit maxRetriesPerRequest on connection is preserved
      const customDriver = createBullMQDriver({
        connection: { host: "127.0.0.1", port: 6379, maxRetriesPerRequest: 3 },
        autorun: false,
      });
      await customDriver.registerProcessor("custom", "task", async () => {});
      expect(workerCalls[1]!.opts.connection.maxRetriesPerRequest).toBe(3);
      await customDriver.close();
    });
  });
});
