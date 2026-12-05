---
title: "Cache and Queues"
description: "Add Redis caching with @dex/adapter-cache and background job queues with @dex/adapter-queue."
---

# Cache and Queues

Two things keep slow work out of your request path: remembering results you have already computed, and moving work that does not belong in the HTTP response into the background. `@dex/adapter-cache` and `@dex/adapter-queue` handle both with minimal setup.

## 1. Enable and construct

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

Dex installs the queue dependency, creates `config/adapters/cache.ts` and `config/adapters/queue.ts`, and adds `REDIS_URL=redis://localhost:6379` to `.env.example`.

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

No connection is opened until your application actually performs its first cache operation.

### Basic cache operations

```ts
// Store a value with a 60-second TTL
await cache.set('user:42', { name: 'Ada' }, 60)

// Read a cached value
const user = await cache.get<{ name: string }>('user:42')

// Check existence or delete a key
const exists = await cache.has('user:42')
await cache.del('user:42')
```

### Read-through caching with `remember()`

Most caching bugs come from writing the same check-compute-store dance everywhere, or from ten concurrent requests missing the cache at once and running the same heavy query ten times. `remember()` handles both: it stores the computed value (including `null`) and coalesces concurrent misses for the same key so the callback runs once:

```ts
const stats = await cache.remember('dashboard:stats', 120, async () => {
  return await computeExpensiveStats()
})
```

## 3. Background jobs with `@dex/adapter-queue`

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

### Enqueueing jobs

Use `dispatch()` to send a job to your `defaultQueue`, or `enqueue()` when you want to target a named queue with per-job options:

```ts
await queue.dispatch('welcome-email', { userId: '42' })

await queue.enqueue(
  'exports',
  'generate-csv',
  { workspaceId: 'ws_1' },
  { delayMs: 5000, attempts: 5 }
)
```

### Registering workers

Register a processor to handle jobs for a queue and job name:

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

During application shutdown, call `await queue.close()` so active queues and workers close cleanly.

## Next

Review the full set of commands in [CLI](../cli/) or prepare your release in [Deployment](../deployment/).
