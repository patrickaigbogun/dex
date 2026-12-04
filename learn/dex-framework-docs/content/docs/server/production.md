---
title: "Production Server"
description: "Run the compiled production server with CSRF protection, Zstd/Gzip compression, Google Fonts, and API-only mode."
---

# Production Server

Dex compiles your server configuration, API routes, and page rendering into a standalone `build/server` executable alongside pre-rendered HTML and content-hashed assets.

## Build and Run

```bash
dex build
dex start -p
```

Or run the compiled binary directly from `build/`:

```bash
cd build
NODE_ENV=production PORT=7990 ./server
```

## Response Compression

Production builds enable Zstd and Gzip response compression by default using Bun's native compression APIs. Configure or disable it in `config/core/server.ts`:

```ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  compression: {
    threshold: 1024, // minimum response size in bytes before compressing
  },
})
```

Set `compression: false` to disable automatic compression.

## CSRF Protection

Enable built-in double-submit CSRF protection backed by `Bun.CSRF` in `config/core/server.ts`:

```ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  csrf: {
    cookieName: 'dex_csrf',
    headerName: 'x-csrf-token',
    ignorePaths: ['/api/webhooks/', '/api/auth/'],
  },
})
```

When enabled:

- Safe requests (`GET`, `HEAD`, `OPTIONS`) automatically issue or refresh a `SameSite=Lax` CSRF cookie (adding `Secure` on HTTPS).
- Mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) must send the matching token in the configured header (`x-csrf-token` by default) unless the path matches `ignorePaths`.

On the frontend, read the `dex_csrf` cookie and attach it as the `x-csrf-token` header on mutating API calls.

## Google Fonts and Variable Fonts

Configure `fonts` in `config/core/server.ts` to inject Google Fonts `<link>` tags, `:root` CSS variables, and `.font-*` utility classes into rendered HTML:

```ts
export default defineServerConfig({
  fonts: {
    sans: 'Inter',
    mono: {
      family: 'JetBrains Mono',
      weights: '100..800',
      display: 'swap',
    },
  },
})
```

For self-hosted local fonts, set `provider: 'none'` on a font entry to generate CSS variables without requesting Google Fonts.

## Runtime Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `7990` | Port to bind (falls back to the next open port if busy) |
| `NODE_ENV` | `production` | Enables immutable asset cache headers, JSON logs, and sanitized error responses |
| `DEX_API_ONLY` | `0` | Set to `1` or `true` to serve only API routes without frontend HTML or assets |
| `DEX_LOG_LEVEL` | `info` | Override minimum log level at runtime |

## Graceful Shutdown and Proxy Headers

The production server handles `SIGINT` and `SIGTERM` cleanly so active requests and log buffers flush before exit. If you run Dex behind a reverse proxy or load balancer, set `trustProxy: true` and restrict `allowedHosts` in `config/core/server.ts`.

## Next

Continue to [Adapters](../adapters/) to add a database, authentication, storage, email, caching, or background queues.
