# Full-Stack Adapters (`config/adapters/`)

Enable modular, lazy-env adapters in `config/adapters/index.ts` and run `dex construct` to install peer dependencies, scaffold config stubs (including `drizzle.config.ts` and `db/schema.ts`), and update `.env.example`.

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: { driver: 'sqlite', url: () => process.env.DATABASE_URL },
  auth: { provider: 'better-auth', basePath: '/api/auth' },
  storage: { driver: 's3', bucket: 'uploads' },
  mail: { transport: 'smtp', host: 'smtp.example.com' },
  cache: { driver: 'redis', url: () => process.env.REDIS_URL },
  queue: { driver: 'bullmq', url: () => process.env.REDIS_URL },
})
```

## Adapter Packages

| Adapter | Package | Key Drivers / Exports |
|---|---|---|
| Database | `@dex/adapter-db` | `sqlite` (`bun:sqlite`), `postgres`, `mysql` (`Bun.SQL`) + Drizzle ORM; `dex db <generate\|migrate\|push\|studio>` |
| Auth | `@dex/adapter-auth` | `better-auth` integration, `elysiaPlugin()`, `getSession()`, `requireAuth` route macros |
| Storage | `@dex/adapter-storage` | `createStorageAdapter` (`s3` via `Bun.S3Client`, `fs` local safe root), `createBrowserStorage` |
| Mail | `@dex/adapter-mail` | Built-in SMTP (`STARTTLS`), HTTP transport, optional queue delegation |
| Cache | `@dex/adapter-cache` | `createRedisCache` (Bun native Redis) with `remember()` stampede coalescing |
| Queue | `@dex/adapter-queue` | `createQueue` (`Queueable`), BullMQ driver, or custom `DexQueueDriver` |
