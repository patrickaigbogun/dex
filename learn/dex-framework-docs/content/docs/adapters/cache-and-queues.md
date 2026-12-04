---
title: "Cache and Queues"
description: "Use Bun native Redis caching with @dex/adapter-cache and BullMQ background jobs with @dex/adapter-queue."
---

# Cache and Queues

Use `@dex/adapter-cache` for fast key-value caching on Bun's native Redis client, and `@dex/adapter-queue` for durable background jobs powered by BullMQ.

## 1. Enable and Construct

Enable `cache` and `queue` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  cache: true,
  queue: true,
})
```

Run `dex construct`:

```bash
dex construct
```

This installs `bullmq`, scaffolds `config/adapters/cache.ts` and `config/adapters/queue.ts`, and adds `REDIS_URL=redis://localhost:6379` to `.env.example`.

## 2. Caching with `@dex/adapter-cache`

Create a cache instance using `createCache`:

```ts
import { createCache } from '@dex/adapter-cache'

export const cache = createCache({
  driver: 'redis',
  url: () => process.env.REDIS_URL,
  prefix: 'myapp:',
})
```

Connection setup is deferred until your first cache call.

### Common Cache Operations

```ts
// Set a value with a 60-second TTL
await cache.set('user:42', { name: 'Ada' }, 60)

// Read a cached value
const user = await cache.get<{ name: string }>('user:42')

// Check existence or delete
const exists = await cache.has('user:42')
await cache.del('user:42')
```

### Read-Through Caching with `remember()`

`remember()` caches computed values (including `null`) and coalesces concurrent misses for the same key so expensive queries only run once:

```ts
const stats = await cache.remember('dashboard:stats', 120, async () => {
  return await computeExpensiveStats()
})
```

## 3. Background Jobs with `@dex/adapter-queue`

Create a `Queueable` instance using `createQueue`:

```ts
import { createQueue } from '@dex/adapter-queue'

export const queue = createQueue({
  driver: 'bullmq',
  url: () => process.env.REDIS_URL,
  defaultQueue: 'default',
  defaultJobOptions: {
    attempts: 3,
    backoffMs: 1000,
    removeOnComplete: true,
  },
})
```

### Enqueue Jobs

Use `dispatch()` for the default queue or `enqueue()` to target a named queue:

```ts
await queue.dispatch('welcome-email', { userId: '42' })

await queue.enqueue(
  'exports',
  'generate-csv',
  { workspaceId: 'ws_1' },
  { delayMs: 5000, attempts: 5 }
)
```

### Register Workers

Register a processor to handle jobs from a queue:

```ts
queue.registerProcessor<{ userId: string }>(
  'default',
  'welcome-email',
  async (job) => {
    console.log('Processing job', job.id, job.data.userId)
  },
  { concurrency: 5 }
)
```

Call `await queue.close()` during shutdown to close queue and worker connections cleanly.

## Next

Review all CLI commands in [CLI](../cli/) or prepare your production rollout in [Deployment](../deployment/).
