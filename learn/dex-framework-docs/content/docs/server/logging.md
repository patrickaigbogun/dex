---
title: "Logging"
description: "Use structured logging with request correlation IDs, rotating logs/dex.log files, and console or fetch capture."
---

# Logging

Dex provides built-in structured logging across development and production, writing to stdout and rotating `logs/dex.log` files with zero external dependencies.

## Enabling Server Logging

Enable logging in `config/core/server.ts`:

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

You can also pass `logging: true` to enable file logging and request correlation with defaults. New projects automatically add `logs/` to `.gitignore`.

## Using `logger` in Your Code

Import `logger` from `@dex/core` (or `@dex/server`) anywhere in your API routes, adapters, or server loaders:

```ts
import { logger } from '@dex/core'

logger.info('Order created', { orderId: 'ord_123', totalCents: 4900 })
logger.warn('Retrying webhook delivery', { attempt: 2 })
logger.error('Payment failed', new Error('Gateway timeout'))
```

Create scoped child loggers that automatically attach shared metadata to every log line:

```ts
const billingLog = logger.child({ module: 'billing' })
billingLog.info('Invoice finalized', { invoiceId: 'inv_456' })
```

When `server.logging` is enabled, the shared `logger` singleton automatically writes to `logs/dex.log` in addition to stdout.

## Request Correlation (`x-request-id`)

When logging is enabled, every incoming HTTP request gets an `x-request-id` header (reusing a valid incoming `x-request-id` header or generating a UUID) and a request-scoped `log` instance on Elysia's route context:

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

Validation errors logged by the request plugin redact raw request payloads automatically so sensitive body fields are not written to log files.

## Console and Outgoing Fetch Capture

- **`captureConsole: true`** mirrors `console.log`, `console.info`, `console.warn`, and `console.error` into `logs/dex.log` without duplicating terminal output.
- **`logFetch: true`** logs outgoing `fetch()` method, `origin + pathname`, HTTP status, and duration in milliseconds while stripping query strings and credentials from logged URLs.

You can also wire these helpers manually on custom servers using `createLogger`, `dexLoggerPlugin`, `installConsoleCapture`, and `installFetchLogging` from `@dex/core` or `@dex/server`.

## Environment Variable Override

Set `DEX_LOG_LEVEL` (`debug`, `info`, `warn`, or `error`) at runtime to adjust verbosity without rebuilding.

## Next

Read [Production Server](./production) to configure CSRF protection, response compression, fonts, and production execution.
