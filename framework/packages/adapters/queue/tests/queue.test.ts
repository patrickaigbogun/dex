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
  type QueueJobOptions,
  type QueueProcessor,
  type QueueProcessorOptions,
} from "../src/index.ts";

describe("@dex/adapter-queue", () => {
  describe("Queueable with custom DexQueueDriver", () => {
    test("delegates enqueue, dispatch (with defaultQueue and queue override), registerProcessor, start, and close", async () => {
      const enqueueCalls: Array<{
        queueName: string;
        jobName: string;
        payload: unknown;
        opts?: QueueJobOptions & { queue?: string };
      }> = [];
      const registerCalls: Array<{
        queueName: string;
        procName: string;
        fn: QueueProcessor<unknown>;
        opts?: QueueProcessorOptions;
      }> = [];
      let startCalls = 0;
      let closeCalls = 0;

      const driver: DexQueueDriver = {
        async enqueue(queueName, jobName, payload, opts) {
          enqueueCalls.push({ queueName, jobName, payload, opts });
          return { id: `job_${enqueueCalls.length}`, name: jobName };
        },
        async registerProcessor(queueName, procName, fn, opts) {
          registerCalls.push({
            queueName,
            procName,
            fn: fn as QueueProcessor<unknown>,
            opts,
          });
        },
        start() {
          startCalls++;
        },
        async close() {
          closeCalls++;
        },
      };

      const queue = new Queueable(driver, "emails");
      const handler: QueueProcessor<{ to: string }> = async () => "ok";

      await queue.registerProcessor("emails", "welcome", handler, {
        concurrency: 3,
      });
      expect(registerCalls).toEqual([
        {
          queueName: "emails",
          procName: "welcome",
          fn: handler as QueueProcessor<unknown>,
          opts: { concurrency: 3 },
        },
      ]);

      const ref1 = await queue.enqueue(
        "billing",
        "invoice.send",
        { id: 1 },
        { attempts: 2 },
      );
      expect(ref1).toEqual({ id: "job_1", name: "invoice.send" });

      // dispatch uses defaultQueue when opts.queue is omitted
      const ref2 = await queue.dispatch("welcome", { to: "b@dex.test" });
      expect(ref2).toEqual({ id: "job_2", name: "welcome" });

      // dispatch overrides defaultQueue when { queue: "audit" } is passed
      const ref3 = await queue.dispatch(
        "audit.log",
        { id: 4 },
        { queue: "audit", priority: 1 },
      );
      expect(ref3).toEqual({ id: "job_3", name: "audit.log" });

      expect(enqueueCalls).toEqual([
        {
          queueName: "billing",
          jobName: "invoice.send",
          payload: { id: 1 },
          opts: { attempts: 2 },
        },
        {
          queueName: "emails",
          jobName: "welcome",
          payload: { to: "b@dex.test" },
          opts: undefined,
        },
        {
          queueName: "audit",
          jobName: "audit.log",
          payload: { id: 4 },
          opts: { queue: "audit", priority: 1 },
        },
      ]);

      queue.start();
      expect(startCalls).toBe(1);

      await queue.close();
      expect(closeCalls).toBe(1);
    });

    test("defaults defaultQueue to 'default' via createQueue({ provider }) and handles optional start()", async () => {
      const enqueuedTo: string[] = [];
      const driver: DexQueueDriver = {
        async enqueue(queueName, jobName) {
          enqueuedTo.push(queueName);
          return { id: "1", name: jobName };
        },
        registerProcessor() {},
        async close() {},
      };

      const queue = createQueue({ provider: driver });
      expect(queue.defaultQueue).toBe("default");
      await queue.dispatch("ping", { ok: true });
      await queue.dispatch("ping", { ok: true }, { queue: "audit" });
      expect(enqueuedTo).toEqual(["default", "audit"]);

      // start() is optional on DexQueueDriver
      expect(queue.start()).toBeUndefined();

      const customDefaultQueue = createQueue({
        provider: driver,
        defaultQueue: "priority",
      });
      await customDefaultQueue.dispatch("ping", { ok: true });
      expect(enqueuedTo).toEqual(["default", "audit", "priority"]);
    });

    test("propagates sync and async errors from driver methods", async () => {
      const syncErrorDriver: DexQueueDriver = {
        async enqueue() {
          throw new Error("Enqueue failed");
        },
        registerProcessor() {
          throw new Error("Register failed");
        },
        async close() {},
      };

      const syncQueue = new Queueable(syncErrorDriver);
      await expect(syncQueue.enqueue("tasks", "x", {})).rejects.toThrow(
        "Enqueue failed",
      );
      expect(() =>
        syncQueue.registerProcessor("tasks", "x", () => {}),
      ).toThrow("Register failed");

      const asyncErrorDriver: DexQueueDriver = {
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

      const asyncQueue = new Queueable(asyncErrorDriver, "primary");
      await expect(asyncQueue.dispatch("job", { a: 1 })).rejects.toThrow(
        "Dispatch rejected",
      );
      await expect(
        asyncQueue.registerProcessor("primary", "*", async () => {}),
      ).rejects.toThrow("Async register rejected");
      await expect(asyncQueue.close()).rejects.toThrow("Close rejected");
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

    test("exercises BullMQ mapping, worker routing, autorun/start, concurrency validation, onError, and close AggregateError", async () => {
      interface QueueInstanceRecord {
        name: string;
        opts: any;
        added: Array<{ name: string; data: unknown; opts?: Record<string, unknown> }>;
        listeners: Map<string, Array<(err: unknown) => void>>;
        closed: number;
      }
      interface WorkerInstanceRecord {
        name: string;
        opts: any;
        processor: (job: {
          id?: string;
          name: string;
          data: unknown;
          attemptsMade?: number;
        }) => Promise<unknown>;
        listeners: Map<string, Array<(err: unknown) => void>>;
        runCalls: number;
        closed: number;
      }

      const queueInstances: QueueInstanceRecord[] = [];
      const workerInstances: WorkerInstanceRecord[] = [];
      let queueCloseErrorFor: Set<string> = new Set();
      let workerCloseErrorFor: Set<string> = new Set();
      let workerRunErrorFor: Set<string> = new Set();
      let seq = 0;

      mock.module("bullmq", () => ({
        Queue: class MockQueue {
          readonly rec: QueueInstanceRecord;
          constructor(name: string, opts: any) {
            this.rec = {
              name,
              opts,
              added: [],
              listeners: new Map(),
              closed: 0,
            };
            queueInstances.push(this.rec);
          }
          async add(name: string, data: unknown, opts?: Record<string, unknown>) {
            this.rec.added.push({ name, data, opts });
            return { id: `m_${++seq}`, name };
          }
          on(event: string, listener: (err: unknown) => void) {
            const list = this.rec.listeners.get(event) ?? [];
            list.push(listener);
            this.rec.listeners.set(event, list);
            return this;
          }
          async close() {
            this.rec.closed++;
            if (queueCloseErrorFor.has(this.rec.name)) {
              throw new Error(`queue close fail: ${this.rec.name}`);
            }
          }
        },
        Worker: class MockWorker {
          readonly rec: WorkerInstanceRecord;
          constructor(
            name: string,
            processor: WorkerInstanceRecord["processor"],
            opts: any,
          ) {
            this.rec = {
              name,
              opts,
              processor,
              listeners: new Map(),
              runCalls: 0,
              closed: 0,
            };
            workerInstances.push(this.rec);
          }
          async run() {
            this.rec.runCalls++;
            if (workerRunErrorFor.has(this.rec.name)) {
              throw new Error(`worker run fail: ${this.rec.name}`);
            }
          }
          on(event: string, listener: (err: unknown) => void) {
            const list = this.rec.listeners.get(event) ?? [];
            list.push(listener);
            this.rec.listeners.set(event, list);
            return this;
          }
          async close() {
            this.rec.closed++;
            if (workerCloseErrorFor.has(this.rec.name)) {
              throw new Error(`worker close fail: ${this.rec.name}`);
            }
          }
        },
      }));

      // 1. mapJobOptions (both defaultJobOptions and per-job opts), maxRetriesPerRequest,
      //    exact vs wildcard '*' routing, missing-processor error, and autorun: false + start()
      const defaultDriver = createBullMQDriver({
        url: "redis://127.0.0.1:6379",
        autorun: false,
        defaultJobOptions: {
          attempts: 2,
          backoffMs: 100,
          removeOnComplete: 50,
          removeOnFail: false,
        },
      });

      const jobRef = await defaultDriver.enqueue(
        "jobs",
        "email.send",
        { to: "alice@dex.test" },
        {
          delayMs: 500,
          backoffMs: 250,
          attempts: 4,
          jobId: "custom-id-1",
          priority: 2,
          removeOnComplete: true,
          removeOnFail: 10,
        },
      );
      expect(jobRef).toEqual({ id: "m_1", name: "email.send" });

      expect(queueInstances).toHaveLength(1);
      const jobsQueue = queueInstances[0]!;
      expect(jobsQueue.opts.connection.maxRetriesPerRequest).toBeUndefined();
      expect(jobsQueue.opts.defaultJobOptions).toEqual({
        attempts: 2,
        backoff: { type: "exponential", delay: 100 },
        removeOnComplete: 50,
        removeOnFail: false,
      });
      expect(jobsQueue.added).toEqual([
        {
          name: "email.send",
          data: { to: "alice@dex.test" },
          opts: {
            delay: 500,
            backoff: { type: "exponential", delay: 250 },
            attempts: 4,
            jobId: "custom-id-1",
            priority: 2,
            removeOnComplete: true,
            removeOnFail: 10,
          },
        },
      ]);

      // Register wildcard first, then exact handler on same queue
      const handled: Array<{ via: string; id?: string; name: string; data: unknown; attemptsMade?: number }> = [];
      await defaultDriver.registerProcessor(
        "jobs",
        "*",
        async (job) => {
          handled.push({ via: "wildcard", ...job });
          return "wild-res";
        },
        { concurrency: 2 },
      );
      await defaultDriver.registerProcessor(
        "jobs",
        "email.send",
        async (job) => {
          handled.push({ via: "exact", ...job });
          return "exact-res";
        },
        { concurrency: 2 },
      );

      expect(workerInstances).toHaveLength(1);
      const jobsWorker = workerInstances[0]!;
      expect(jobsWorker.opts.connection.maxRetriesPerRequest).toBeNull();
      expect(jobsWorker.opts.autorun).toBe(false);
      expect(jobsWorker.opts.concurrency).toBe(2);

      // autorun: false does not run automatically even after next tick
      await Bun.sleep(15);
      expect(jobsWorker.runCalls).toBe(0);

      // Explicit start() triggers run() once (idempotent on repeated calls)
      defaultDriver.start?.();
      defaultDriver.start?.();
      expect(jobsWorker.runCalls).toBe(1);

      // Invoke BullMQ Worker processor directly: exact match wins over '*'
      const exactOut = await jobsWorker.processor({
        id: "j1",
        name: "email.send",
        data: { to: "alice@dex.test" },
        attemptsMade: 1,
      });
      expect(exactOut).toBe("exact-res");

      // Unmatched job name falls back to '*'
      const wildOut = await jobsWorker.processor({
        id: "j2",
        name: "user.created",
        data: { userId: 42 },
        attemptsMade: 0,
      });
      expect(wildOut).toBe("wild-res");

      expect(handled).toEqual([
        {
          via: "exact",
          id: "j1",
          name: "email.send",
          data: { to: "alice@dex.test" },
          attemptsMade: 1,
        },
        {
          via: "wildcard",
          id: "j2",
          name: "user.created",
          data: { userId: 42 },
          attemptsMade: 0,
        },
      ]);

      // Conflicting concurrency on the same queue throws
      await expect(
        defaultDriver.registerProcessor("jobs", "other", async () => {}, {
          concurrency: 5,
        }),
      ).rejects.toThrow(/Conflicting concurrency \(5\) for queue "jobs"/);

      // Invalid concurrency throws
      await expect(
        defaultDriver.registerProcessor("jobs", "bad", async () => {}, {
          concurrency: 0,
        }),
      ).rejects.toThrow(/Invalid concurrency/i);

      await defaultDriver.close();
      expect(jobsQueue.closed).toBe(1);
      expect(jobsWorker.closed).toBe(1);

      // Post-close operations remain rejected after closing an active driver
      await expect(defaultDriver.enqueue("jobs", "ping", { n: 2 })).rejects.toThrow(
        /Queue driver is closed/i,
      );
      await expect(
        defaultDriver.registerProcessor("jobs", "ping", async () => {}),
      ).rejects.toThrow(/Queue driver is closed/i);
      expect(() => defaultDriver.start?.()).toThrow(/Queue driver is closed/i);

      // 2. Missing processor error when no exact or '*' processor exists, plus autorun: true
      const errors: Array<{ err: Error; context: { source: string; queueName: string } }> = [];
      const autorunDriver = createBullMQDriver({
        connection: { host: "127.0.0.1", port: 6379, maxRetriesPerRequest: 3 },
        onError(err, context) {
          errors.push({ err, context });
        },
      });
      await autorunDriver.enqueue("events", "ping", {});
      await autorunDriver.registerProcessor("events", "known", async () => "ok");

      const eventsQueue = queueInstances[1]!;
      const eventsWorker = workerInstances[1]!;
      expect(eventsWorker.opts.connection.maxRetriesPerRequest).toBe(3);

      // Wait for deferred autorun tick
      await Bun.sleep(15);
      expect(eventsWorker.runCalls).toBe(1);

      await expect(
        eventsWorker.processor({ id: "j3", name: "unknown.job", data: {} }),
      ).rejects.toThrow(/No processor registered for job "unknown\.job" on queue "events"/);

      // 3. onError receives queue error events, worker error events, and worker.run() rejections
      for (const listener of eventsQueue.listeners.get("error") ?? []) {
        listener(new Error("queue-boom"));
      }
      for (const listener of eventsWorker.listeners.get("error") ?? []) {
        listener("worker-string-boom");
      }

      workerRunErrorFor = new Set(["run-err-queue"]);
      await autorunDriver.registerProcessor("run-err-queue", "task", async () => {});
      await Bun.sleep(15);

      expect(errors).toHaveLength(3);
      expect(errors[0]!.err.message).toBe("queue-boom");
      expect(errors[0]!.context).toEqual({ source: "queue", queueName: "events" });
      expect(errors[1]!.err.message).toBe("worker-string-boom");
      expect(errors[1]!.context).toEqual({ source: "worker", queueName: "events" });
      expect(errors[2]!.err.message).toBe("worker run fail: run-err-queue");
      expect(errors[2]!.context).toEqual({ source: "worker", queueName: "run-err-queue" });

      // 4. close() throws AggregateError when multiple resources fail to close
      queueCloseErrorFor = new Set(["events"]);
      workerCloseErrorFor = new Set(["events"]);
      let closeErr: unknown;
      try {
        await autorunDriver.close();
      } catch (err) {
        closeErr = err;
      }
      expect(closeErr).toBeInstanceOf(AggregateError);
      const agg = closeErr as AggregateError;
      expect(agg.errors).toHaveLength(2);
      expect(agg.errors.map((e: Error) => e.message).sort()).toEqual([
        "queue close fail: events",
        "worker close fail: events",
      ]);

      // Single resource failure rethrows the single error directly
      queueCloseErrorFor = new Set(["single-fail"]);
      workerCloseErrorFor = new Set();
      const singleFailDriver = createBullMQDriver({
        url: "redis://127.0.0.1:6379",
        autorun: false,
      });
      await singleFailDriver.enqueue("single-fail", "job", {});
      await expect(singleFailDriver.close()).rejects.toThrow("queue close fail: single-fail");
    });
  });
});
