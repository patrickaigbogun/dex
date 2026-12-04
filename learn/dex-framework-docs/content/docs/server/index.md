---
title: "Server"
description: "Configure your Dex Elysia server for static assets, rendering modes, security, compression, and logging."
---

# Server

Dex runs on a unified Elysia HTTP server across development and production. It serves your `routes/api/` endpoints, handles `ssr`, `isr`, `ppr`, `ssg`, and `spa` page rendering, serves cache-busted static assets, and includes production-ready security and observability out of the box.

## Reading Order

1. [Serving Assets](./serving-assets) — Serve `/assets/*` with proper caching headers in development and production.
2. [SPA Fallback](./spa-fallback) — Understand how frontend routes, pre-rendered HTML, subdomains, and Google Fonts are served.
3. [Dev Reload](./dev-reload) — Live browser reload and console forwarding in development.
4. [Logging](./logging) — Structured application logging, request IDs, console/fetch capture, and rotating `logs/dex.log` files.
5. [Production Server](./production) — CSRF protection, Zstd/Gzip compression, API-only mode, and running `build/server`.

## Server Configuration Overview

Configure server behavior in `config/core/server.ts`:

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

## Elysia Route Macros and Web Handlers

`@dex/core` exports `dexMacros()` and `mountWebHandler()` so you can add HTTP cache headers declaratively or mount standard Fetch handlers inside `routes/api/`:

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
