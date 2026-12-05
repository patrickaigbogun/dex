---
title: "Server"
description: "Configure your Dex server for static assets, rendering modes, security, compression, and logging."
---

# Server

Dex runs one HTTP server across both development and production. From a single place, it serves your `routes/api/` endpoints, handles `ssr`, `isr`, `ppr`, `ssg`, and `spa` page rendering, delivers cache-busted static assets, and applies security defaults, compression, and structured logging.

## Reading Order

1. [Serving Assets](./serving-assets): Deliver `/assets/*` with environment-aware cache headers.
2. [SPA Fallback](./spa-fallback): Serve pre-rendered HTML, subdomain redirects, Google Fonts, and fallback routes.
3. [Dev Reload](./dev-reload): Refresh the browser automatically during development.
4. [Logging](./logging): Structured application logging, request correlation IDs, and rotating `logs/dex.log` files.
5. [Production Server](./production): CSRF protection, Zstd and Gzip compression, API-only mode, and running `build/server`.

## Server Configuration Overview

You configure how the server behaves in `config/core/server.ts`:

```ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  port: 7990,
  trustProxy: false,
  allowedHosts: ['example.com'],
  subdomains: {
    docs: '/docs',
  },
  fonts: {
    sans: 'Inter',
  },
  compression: true,
  csrf: true,
  logging: true,
})
```

## Route Macros and Web Handlers

`@dex/core` provides `dexMacros()` for declarative HTTP cache headers and `mountWebHandler()` for mounting standard Fetch handlers alongside your `routes/api/` endpoints:

```ts
import { Elysia } from 'elysia'
import { dexMacros, mountWebHandler } from '@dex/core'

export const publicRoutes = new Elysia()
  .use(dexMacros())
  .get(
    '/catalog',
    () => ({ items: ['Starter', 'Pro'] }),
    { cache: { maxAge: 60, swr: 300 } }
  )

// Mount any standard (req: Request) => Response handler
mountWebHandler(publicRoutes, '/webhook', async (req) => {
  return Response.json({ ok: true })
})
```

## Calling Your Server APIs

Once your API routes are in place under `routes/api/`, you do not have to maintain request types or URL strings by hand on the frontend. Pair your server routes with [Pie (Typed API Client)](../pie/) to generate and call a typed client that stays aligned with your API endpoints.
