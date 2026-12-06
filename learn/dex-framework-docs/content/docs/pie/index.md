---
title: "Pie (Typed API Client)"
description: "Generate and call a typed, resilient HTTP API client from any OpenAPI specification with @dex/pie."
---

# Typed API Client (`@dex/pie`)

Sooner or later, every frontend needs to talk to an API. Writing raw `fetch` calls by hand works for the first few endpoints, then quickly drifts out of sync with the backend: URL typos slip in, query parameters lose their types, retries accidentally duplicate mutations, and cross-origin calls carry headers they should not.

`@dex/pie` gives you a typed route-tree HTTP client generated directly from an OpenAPI 3.0 or 3.1 specification. It runs on standard `fetch`, `Headers`, `Request`, and `AbortSignal`, so the same client works in browsers, Bun, Node.js, Deno, and Cloudflare Workers without pulling a backend framework into your frontend bundle.

```ts
// Chainable, type-safe API calls
const { data, error, status } = await api.v1.guilds('123').channels('456').messages.get({
  query: { limit: 50 },
})
```

## What Pie gives you

- **Works with any backend**: Point Pie at any OpenAPI 3.0, 3.1, or Swagger specification (JSON or YAML, up to 50 MB) and generate an autocompleteable TypeScript route tree.
- **Safe retries by default**: Network glitches and transient `5xx` errors are retried with exponential backoff and jitter only for idempotent HTTP methods (`GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`). `POST` and `PATCH` are never retried automatically unless you opt in.
- **Defensive path and credential handling**: Dynamic path segments are validated against `.`, `..`, `/`, and `\` before encoding, and global auth headers are stripped automatically if a per-request `baseUrl` points to another origin.
- **Timeouts, raw bodies, and hooks**: Pass `timeoutMs` or an `AbortSignal` per call, send JSON or raw binary and form payloads directly, and hook into `onRequest`, `onResponse`, and `onError`.

## 1. Generating a client (`dex pie generate`)

Point `dex pie generate` at a remote OpenAPI URL or a local file in either YAML or JSON format:

```bash
# From a remote URL (JSON or YAML)
dex pie generate https://api.example.com/openapi.yaml

# Or from a local file
dex pie generate ./openapi.json
dex pie generate ./openapi.yaml
```

If you prefer to run code generation from a build script, call `generateApi` from `@dex/pie/generator`:

```ts
import { generateApi } from '@dex/pie/generator'

await generateApi({
  spec: './openapi.yaml',
  outTs: '.dex/generated/api.ts',
  prefix: '/api',
  defaultBaseUrl: 'https://api.example.com',
})
```

### Safe TypeScript output from external specs

Because OpenAPI specs can come from external services or teams, both `dex pie generate` and `@dex/pie/generator` sanitize metadata before writing TypeScript:

- Schema `$ref` names, dynamic route parameter names, and TypeScript reserved words are normalized with `sanitizeTsIdentifier`.
- Object property names and query parameter keys that are not valid identifiers are safely JSON-quoted.
- `info.title` and `info.version` strip `\r`, `\n`, `\u2028`, and `\u2029` so comments cannot break out into generated code.

### Configuring generation in `config/core/api.ts`

Once your spec location is set in `config/core/api.ts` (and re-exported by `config/core/index.ts`), running `dex pie generate` needs no arguments at all:

```ts
// config/core/api.ts
import { defineApiConfig } from '@dex/core'

export default defineApiConfig({
  spec: 'https://api.example.com/openapi.yaml',
  url: 'https://api.example.com',
  outTs: '.dex/generated/api.ts',
  prefix: '/api', // Stripped so route calls start cleanly at api.v1...
})
```

```bash
dex pie generate
```

This writes `.dex/generated/api.ts` with:

- All schema models and DTO types (including `oneOf` and `anyOf` unions, `enum` literals, `additionalProperties` maps, and `format: 'binary'` mapped to `Blob | File`).
- The `ApiRoutes` route-tree interface.
- A preconfigured `createApiClient(options?)` factory.

## 2. Setting up your client (`lib/api.ts`)

Create a shared client instance in `lib/api.ts` using `createPie`:

```ts
// lib/api.ts
import { createPie } from '@dex/pie'
import type { ApiRoutes } from '@dex/generated/api'

export const api = createPie<ApiRoutes>({
  baseUrl: process.env.PUBLIC_API_URL || 'https://api.example.com',
  prefix: '/api',
  headers: () => ({
    Authorization: `Bearer ${getAuthToken()}`,
  }),
  retry: {
    retries: 2,
    minDelayMs: 150,
    maxDelayMs: 1500,
    factor: 2,
    jitter: 0.2,
    methods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'],
    retryOnStatuses: [408, 425, 429, 500, 502, 503, 504],
  },
})
```

### How default retries behave

By default, `@dex/pie` retries only idempotent methods (`['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']`) on network errors and status codes `[408, 425, 429, 500, 502, 503, 504]`. `POST` and `PATCH` are excluded so a transient `500` never creates duplicate records behind your back.

When an endpoint uses an idempotency key or you need custom retry rules, you can opt in explicitly:

```ts
export const idempotentPostApi = createPie<ApiRoutes>({
  baseUrl: 'https://api.example.com',
  retry: {
    retries: 3,
    methods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'POST'],
    // Or supply a custom predicate (bypasses the default method allowlist):
    retryOn: ({ attempt, method, response, error }) => {
      if (error) return attempt <= 2
      return Boolean(response && response.status >= 500)
    },
  },
})
```

## 3. Making requests

### Static routes and query parameters

Every endpoint returns `{ data, error, status }`, so error handling stays explicit and consistent:

```ts
// GET /api/v1/health?verbose=true
const { data, error, status } = await api.v1.health.get({
  query: { verbose: true },
})

if (error) {
  console.error('Health check failed:', status, error)
} else {
  console.log('Uptime:', data.uptime)
}
```

### Dynamic path parameters and traversal checks

Pass dynamic path segments as function calls along the route chain:

```ts
// GET /api/v1/guilds/123/channels/456/messages?limit=50
const { data: messages } = await api.v1
  .guilds('123')
  .channels('456')
  .messages.get({
    query: { limit: 50 },
  })
```

Before building the URL, Pie trims each segment, rejects `.`, `..`, `/`, and `\` (throwing `[dex-pie] Invalid path segment: ...` to block path traversal), and encodes the segment with `encodeURIComponent`.

### JSON and raw binary bodies

Plain objects are serialized with `JSON.stringify` and sent with `content-type: application/json` unless you provide your own content type header. Raw `Uint8Array`, `ArrayBuffer`, `FormData`, `Blob`, `URLSearchParams`, and `string` bodies are handed directly to `fetch`:

```ts
// JSON body
const { data: message } = await api.v1
  .channels('456')
  .messages.post({
    body: { content: 'Hello Dex!' },
  })

// Multipart FormData upload
const form = new FormData()
form.append('file', fileBlob, 'avatar.png')
await api.v1.uploads.post({ body: form })

// Raw Uint8Array binary payload
const bytes = new Uint8Array([1, 2, 3, 4])
await api.v1.telemetry.post({
  body: bytes,
  headers: { 'content-type': 'application/octet-stream' },
})
```

### Per-request timeouts and cancellation

Pass `timeoutMs` on any call to enforce a per-request deadline with `AbortSignal.timeout(timeoutMs)`. If you also pass your own `signal`, Pie combines both signals using `AbortSignal.any([signal, timeoutSignal])`:

```ts
const controller = new AbortController()

const { data, error } = await api.v1.reports.get({
  timeoutMs: 5000,
  signal: controller.signal,
})
```

### Cross-origin safety on `baseUrl` overrides

You can override `baseUrl` for a single request when calling an external service:

```ts
// Call an external endpoint with a one-off baseUrl:
const { data: voiceSession } = await api.voice.session.get({
  baseUrl: 'https://voice.example.com',
  headers: {
    'X-Special-Scope': 'voice:read',
  },
})
```

Whenever a per-request `baseUrl` resolves to a different origin than the client's configured `baseUrl` (or `window.location.origin`, or uses a protocol-relative `//` URL), global `headers` such as `Authorization` tokens are stripped automatically so credentials never leak across origins. Only the headers you pass explicitly on that request are sent.

## 4. Direct server type sharing in a monorepo (optional)

If your frontend and server live in the same TypeScript monorepo and share an app type directly instead of going through an OpenAPI spec, `@dex/pie` also exports `treatyPie`:

```ts
import { treatyPie } from '@dex/pie/treaty'
import type { App } from './server'

export const api = treatyPie<App>('http://localhost:3000')
```
