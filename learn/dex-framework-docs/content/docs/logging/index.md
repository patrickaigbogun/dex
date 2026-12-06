---
title: "Logging"
description: "Use structured logging with request correlation IDs, rotating logs/dex.log files, and console or fetch capture."
---

# Logging

Dex includes structured logging for both development and production. On server and container runtimes, logs write to `stdout` and rotate into `logs/dex.log` without any external logging packages. See [Deployment Target Behavior](#deployment-target-behavior) for serverless and static hosting targets.

## Enabling Server Logging

Turn on and configure logging in `config/core/server.ts`:

```ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  logging: {
    level: 'info',        // 'debug' | 'info' | 'warn' | 'error'
    format: 'pretty',     // defaults to 'pretty' in dev, 'json' in production
    file: true,           // writes to logs/dex.log
    dir: 'logs',          // custom directory (default: 'logs')
    maxSizeBytes: 10 * 1024 * 1024, // rotate at 10 MB
    maxFiles: 7,          // keep 7 rotated files
    captureConsole: true, // mirror console.log/warn/error into logs/dex.log
    logFetch: true,       // log outgoing fetch() calls with stripped query params
  },
})
```

You can also pass `logging: true` to turn on file logging and request correlation with the standard defaults. Newly scaffolded projects already include `logs/` in `.gitignore`.

## Using `logger` in Your Code

Import `logger` from `@dex/core` (or `@dex/server`) inside any API route, adapter, or server `loader()`:

```ts
import { logger } from '@dex/core'

logger.info('Order created', { orderId: 'ord_123', totalCents: 4900 })
logger.warn('Retrying webhook delivery', { attempt: 2 })
logger.error('Payment failed', new Error('Gateway timeout'))
```

Create scoped child loggers when you want shared context attached automatically to every entry:

```ts
const billingLog = logger.child({ module: 'billing' })
billingLog.info('Invoice finalized', { invoiceId: 'inv_456' })
```

When `server.logging` is enabled, the shared `logger` writes to `logs/dex.log` as well as stdout.

## Request Correlation (`x-request-id`)

When logging is enabled, every incoming HTTP request receives a fresh UUID in the `x-request-id` header by default and exposes a request-scoped `log` instance on the route handler context. Incoming `x-request-id` headers are only reused when `dexLoggerPlugin({ trustProxy: true })` is explicitly configured:

```ts
// routes/api/orders.ts
import { Elysia } from 'elysia'

export const orderRoutes = new Elysia({ prefix: '/orders' }).post(
  '/',
  ({ log, requestId }) => {
    log.info('Processing order', { requestId })
    return { ok: true, requestId }
  }
)
```

When validation errors occur, the request logger redacts raw request payloads automatically so sensitive body fields never land in log files.

## Console and Outgoing Fetch Capture

- **`captureConsole: true`**: Mirrors `console.log`, `console.info`, `console.warn`, and `console.error` into `logs/dex.log` without duplicating terminal output.
- **`logFetch: true`**: Logs outgoing `fetch()` calls with method, `origin + pathname`, HTTP status, and duration in milliseconds while stripping query strings and credentials from logged URLs.

If you assemble a custom server entry, you can wire these pieces directly using `createLogger`, `dexLoggerPlugin`, `installConsoleCapture`, and `installFetchLogging` from `@dex/core` or `@dex/server`.

## Environment Variable Override

Set `DEX_LOG_LEVEL` to `debug`, `info`, `warn`, or `error` at runtime to change log verbosity without rebuilding.

## Deployment Target Behavior

How `logs/dex.log` and `stdout`/`stderr` behave depends on where you host your application:

- **Full-Stack Container Targets (`docker`, `railway`, `render`)**: Running the compiled `build/server` binary supports persistent `logs/dex.log` rotation alongside `stdout` and `stderr`. Mount persistent storage on your configured `dir` (default `logs`) if you want rotated log files kept across container restarts.
- **Vercel (`bun1.x` Serverless Runtime)**: Vercel's serverless filesystem is ephemeral, so `logs/dex.log` is not persisted across invocations. Dex outputs structured JSON logs to `stdout` and `stderr` for Vercel Runtime Logs and Observability. Running `dex deploy vercel` prints a warning reminding you of this behavior and notes Vercel Blob or log drains if you need persistent log files.
- **Cloudflare Assets and Netlify**: These targets host static, SPA, and SSG output only. Because no Dex server process runs on these hosts, server-side `logger` output and `logs/dex.log` rotation do not apply.

## Next

Read [Security](../security/) to configure CSRF protection and security defaults, [Server Package Reference](../packages/server) for compression and fonts, [Production Build](../deployment/production-build) for running the compiled server, and [Deployment Platforms](../deployment/platforms) for target-specific behavior.
