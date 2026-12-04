---
title: "Adapters"
description: "Configure database, authentication, storage, email, caching, and background queues with config/adapters/ and dex construct."
---

# Adapters

Dex ships six modular, provider-agnostic adapters for common backend and full-stack capabilities. Every adapter resolves environment variables lazily at runtime, so importing your configuration never fails during builds or tests.

## How Adapters Work

1. **Enable adapters in `config/adapters/index.ts`**:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: true,
  auth: true,
  storage: true,
  mail: true,
  cache: true,
  queue: true,
})
```

You can pass `true` to use the standard defaults or pass an options object directly.

2. **Run `dex construct`**:

```bash
dex construct
```

`dex construct` inspects `config/adapters/index.ts` and does three things safely:

- Installs only the peer dependencies needed by the adapters you enabled (`drizzle-orm` and `drizzle-kit` for `db`, `better-auth` for `auth`, `bullmq` for `queue`). Storage, mail, and Redis cache run natively on Bun with zero external dependencies.
- Scaffolds typed override files in `config/adapters/<name>.ts` (plus `drizzle.config.ts` when `db` is enabled) without overwriting files you have already customized.
- Appends any missing environment variable keys to `.env.example`.

Pass `--dry-run` to preview every file, package, and environment variable before writing to disk:

```bash
dex construct --dry-run
```

## Available Adapters

| Adapter | Package | Built-in Drivers | Guide |
|---|---|---|---|
| **Database** | `@dex/adapter-db` | SQLite, PostgreSQL, MySQL via Drizzle ORM | [Database](./database) |
| **Authentication** | `@dex/adapter-auth` | Better Auth + Elysia session & `requireAuth` macro | [Authentication](./auth) |
| **Storage** | `@dex/adapter-storage` | S3 (`Bun.S3Client`), local filesystem, browser storage | [Storage](./storage) |
| **Mail** | `@dex/adapter-mail` | SMTP (`STARTTLS`/TLS), HTTP API, queue delegation | [Mail](./mail) |
| **Cache** | `@dex/adapter-cache` | Bun native Redis (`remember`, TTL, prefixing) | [Cache and Queues](./cache-and-queues) |
| **Queue** | `@dex/adapter-queue` | BullMQ (`Queueable`, workers, retries, delays) | [Cache and Queues](./cache-and-queues) |

## Bring Your Own Provider

Every adapter accepts a custom `provider` object if you want to swap in a different backend or mock implementation in tests while keeping the same application code.
