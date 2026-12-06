---
title: "Security"
description: "Protect forms and APIs with CSRF verification, lock down trusted hosts and proxy headers, serve static assets safely, hide production stack traces, and compress responses."
---

# Security

Securing a web application means closing off the common gaps between browser requests, reverse proxies, static files, and error responses. Rather than leaving you to stitch middleware together by hand, Dex builds five practical security and hardening surfaces directly into `config/core/server.ts` and its production server runtime.

## 1. Protecting Forms and State-Changing Requests (`server.csrf`)

**The problem:** Because browsers send session cookies automatically on cross-site requests, an attacker on another domain can submit a hidden form or `fetch` request to your backend and trigger actions on behalf of a logged-in user.

**How Dex helps:** Dex provides opt-in double-submit cookie and header CSRF protection in production (`dex start -p` and `build/server`), backed by `Bun.CSRF`. Enable it in `config/core/server.ts`:

```ts
// config/core/server.ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  csrf: {
    secret: process.env.CSRF_SECRET,
    cookieName: 'dex_csrf',
    headerName: 'x-csrf-token',
    ignorePaths: ['/api/webhooks'],
  },
})
```

You can also pass `csrf: true` to use the standard defaults (`dex_csrf` cookie, `x-csrf-token` header).

How verification behaves at runtime:

- **Safe methods (`GET`, `HEAD`, `OPTIONS`)**: Dex issues a signed CSRF token in the `dex_csrf` cookie with `Path=/; SameSite=Lax`, adding `; Secure` automatically when the request arrives over HTTPS or `X-Forwarded-Proto: https`.
- **Mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`)**: Dex compares the `x-csrf-token` request header against the `dex_csrf` cookie in constant time and verifies the signature. Missing or mismatched tokens are rejected with `403 Forbidden`.
- **Exempt paths**: Public third-party webhooks (such as payment or Git provider callbacks) cannot attach your CSRF header, so list those prefixes in `ignorePaths`.

From browser code, read the `dex_csrf` cookie value and pass it in the `x-csrf-token` header when making state-changing requests.

## 2. Locking Down Trusted Hosts and Proxy Headers (`server.allowedHosts`, `server.trustProxy`)

**The problem:** Applications deployed behind a reverse proxy or exposed directly on the internet can receive forged `Host` or `X-Forwarded-*` headers. Attackers use host header spoofing for password-reset link poisoning, subdomain routing bypasses, and cache poisoning.

**How Dex helps:** Configure `allowedHosts` and `trustProxy` in `config/core/server.ts`:

```ts
// config/core/server.ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  trustProxy: true,
  allowedHosts: ['example.com', 'www.example.com', 'app.example.com'],
})
```

- **`trustProxy` (default `false`)**: When `false`, Dex ignores `X-Forwarded-Host` and `X-Forwarded-Proto` completely and reads the host and protocol directly from the incoming request URL and `Host` header. Only enable `trustProxy: true` when your server sits behind a proxy you control (such as Nginx, Caddy, Cloudflare, or a platform load balancer) that overwrites those headers.
- **`allowedHosts` (default `[]`)**: When non-empty, Dex validates the resolved hostname against your allowlist on page requests, subdomain resolution, and `/__dex/data` loader requests. Any request carrying an unrecognized host is rejected immediately with `403 Forbidden`.

## 3. Safe Static Asset Serving

**The problem:** Serving files from disk without strict path normalization can let crafted requests escape the public folder (`../../etc/passwd`, `%2e%2e`, backslashes, or null bytes) or expose directory listings.

**How Dex helps:** Dex mounts `/assets/*` through `dexAssetsRoute` (`web/public/assets` in development, `build/assets` in production) with built-in containment checks:

- Rejects raw or URL-decoded `\0`, `\`, and `..` path segments with `400 Bad Request`.
- Normalizes paths with POSIX path resolution and verifies the resolved target stays strictly inside the configured assets directory.
- Serves only regular files (`statSync(filePath).isFile()`), returning `404 Not Found` for directories so directory listings are never exposed.
- Applies `cache-control: no-store` during development and `public, max-age=31536000, immutable` in production.

## 4. Clean Production Errors

**The problem:** Returning raw exception messages, file paths, or stack traces in HTTP responses helps attackers map your runtime environment, dependencies, and internal endpoints.

**How Dex helps:** Dex separates development diagnostics from production responses automatically:

- During local development, server initialization errors and failed renders display detailed messages and stack traces so you can fix them quickly.
- When `NODE_ENV=production` (including `dex start -p` and the compiled `build/server` binary), unhandled errors in SSR, ISR, PPR, and `/__dex/data` loader endpoints are logged on the server and return a plain `500 Internal Server Error` response to the client without stack traces.
- On the client side, adding `web/error.tsx` lets you present a controlled recovery screen to users without exposing raw internal error objects.
- When `server.logging` is enabled, validation error logs automatically redact raw request payloads so passwords, tokens, and form bodies do not end up in `logs/dex.log`.

## 5. Response Compression (`server.compression`)

**The problem:** Uncompressed HTML, JSON, CSS, and JavaScript payloads consume unnecessary bandwidth, increase egress costs, and slow down responses on mobile networks.

**How Dex helps:** Response compression is enabled by default (`compression: true`) in the production server (`dex start -p` and `build/server`). You can tune the minimum byte threshold or disable it in `config/core/server.ts`:

```ts
// config/core/server.ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  compression: {
    threshold: 1024, // Minimum payload size in bytes before compressing
  },
})
```

How `compression` behaves:

- Negotiates `zstd` (via `Bun.zstdCompressSync`) or `gzip` (via `Bun.gzipSync`) based on the client's `Accept-Encoding` header and sets `Vary: Accept-Encoding`.
- Compresses text, HTML, JSON, JavaScript, XML, and SVG payloads above `threshold` bytes (default `1024`).
- Automatically skips small payloads, `204`/`304` responses, `HEAD` requests, `text/event-stream` SSE streams, binary content types, and responses that already set `Content-Encoding`.

## Full `config/core/server.ts` Example

```ts
// config/core/server.ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  port: 7990,
  trustProxy: true,
  allowedHosts: ['example.com', 'www.example.com'],
  csrf: {
    secret: process.env.CSRF_SECRET,
    ignorePaths: ['/api/webhooks'],
  },
  compression: {
    threshold: 1024,
  },
  logging: {
    level: 'info',
    file: true,
  },
})
```

## Next

- [Config Schema](../config/): All configuration options across `config/core/`, `config/adapters/`, and `config/deploy/`.
- [Logging](../logging/): Request correlation IDs, log rotation, and console or fetch capture.
- [Production Build](../deployment/production-build): Compiling and running your hardened production server.
