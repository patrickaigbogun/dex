---
title: "Adapters"
description: "Configure database, authentication, storage, email, caching, and background queues with config/adapters/ and dex construct."
---

# Adapters

Most web applications eventually need the same half-dozen capabilities: a database, user sessions, file storage, email, caching, and background jobs. Without a clear boundary, each one drags its own setup script, environment quirks, and client wiring into the middle of your codebase.

Dex handles these through six modular adapters. Each adapter gives you a consistent interface for a common backend job, and each one reads its environment variables lazily at runtime so importing your configuration never fails during builds or tests.

## How adapters work

Setting up an adapter in Dex follows two steps.

First, turn on the adapters you want in `config/adapters/index.ts`. Passing `true` selects the standard defaults, or you can pass an options object directly:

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

Second, run the construct command:

```bash
dex construct
```

`dex construct` reads `config/adapters/index.ts` and handles the setup safely:

- It installs only the packages required by the adapters you enabled. Storage, mail, and Redis caching work out of the box with no extra packages.
- It scaffolds typed configuration files in `config/adapters/<name>.ts` (along with `drizzle.config.ts` when `db` is enabled), leaving any file you have already edited untouched.
- It appends any missing environment variable keys to `.env.example`.

If you want to inspect what will change before anything is written to disk, pass `--dry-run`:

```bash
dex construct --dry-run
```

## Available adapters

| Adapter | Package | What it covers | Guide |
|---|---|---|---|
| **Database** | `@dex/adapter-db` | SQLite, PostgreSQL, and MySQL queries and migrations | [Database](./database) |
| **Authentication** | `@dex/adapter-auth` | Sessions, sign-in flows, and route protection | [Authentication](./auth) |
| **Storage** | `@dex/adapter-storage` | S3-compatible object storage, local files, and browser storage | [Storage](./storage) |
| **Mail** | `@dex/adapter-mail` | SMTP and HTTP email delivery, with optional queueing | [Mail](./mail) |
| **Cache** | `@dex/adapter-cache` | Key-value caching, TTL expiration, and read-through helpers | [Cache and Queues](./cache-and-queues) |
| **Queue** | `@dex/adapter-queue` | Background jobs, worker processors, retries, and delays | [Cache and Queues](./cache-and-queues) |

## Bringing your own provider

Every adapter accepts a custom `provider` object. When you need a different backend or want to swap in a lightweight test double, you can pass your own provider implementation while keeping the rest of your application code unchanged.
