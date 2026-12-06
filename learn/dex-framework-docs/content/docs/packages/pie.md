---
title: "Pie"
description: "API reference for @dex/pie typed proxy client, OpenAPI code generator, Elysia spec extraction, and retry options."
---

# Pie API Reference (`@dex/pie`)

`@dex/pie` provides a runtime-agnostic typed API client (`createPie`), an OpenAPI TypeScript generator (`generateApi`), an in-memory Elysia extractor (`generatePieFromElysia`), and a resilient Eden Treaty wrapper (`treatyPie`).

For walkthroughs and usage patterns, see [Typed API Client](../apis/typed-client).

## Exports

```ts
import pie, {
  createPie,
  generateApi,
  generatePieFromElysia,
  treatyPie,
  type PieOptions,
  type PieRetryOptions,
  type PieRequestOptions,
  type PieResponse,
  type PieMethod,
  type PieClient,
  type GenerateApiOptions,
  type ElysiaAppLike,
  type GeneratePieFromElysiaOptions,
  type PieTreatyOptions,
} from '@dex/pie'
```

The default export (`pie`) is an alias for `createPie`.

## `createPie<Schema>(baseUrlOrOpts?, maybeOpts?)`

Creates a recursive `Proxy` route tree typed against a generated `ApiRoutes` contract (or custom schema type). Dynamic path segments are passed as function calls, and HTTP verbs (`.get`, `.post`, `.put`, `.delete`, `.patch`, `.head`, `.options`) execute requests.

```ts
import { createPie } from '@dex/pie'
import type { ApiRoutes } from '../.dex/generated/api'

export const api = createPie<ApiRoutes>({
  baseUrl: 'https://api.example.com',
  prefix: '/api',
  headers: () => ({ Authorization: `Bearer ${getToken()}` }),
  retry: { retries: 3, minDelayMs: 200 },
})

const { data, error, status } = await api.v1.users('42').get({
  query: { include: 'profile' },
  timeoutMs: 5000,
})
```

### `PieOptions`

| Option | Type | Description |
|---|---|---|
| `baseUrl` | `string` | Base URL prepended to requests (falls back to `PUBLIC_API_URL`, `NEXT_PUBLIC_API_URL`, or `VITE_API_URL`) |
| `prefix` | `string` | Path prefix inserted before route segments (e.g. `'/api'`) |
| `headers` | `Record<string, string> \| (() => ...)` | Static or dynamic headers merged into each request (stripped on cross-origin per-call `baseUrl` overrides) |
| `fetch` | `(input, init?) => Promise<Response>` | Custom `fetch` implementation (defaults to `globalThis.fetch`) |
| `retry` | `PieRetryOptions` | Retry and exponential backoff configuration |
| `onRequest` | `(ctx: { url, init }) => void \| Promise<void>` | Hook called before each attempt |
| `onResponse` | `(ctx: { response, url }) => void \| Promise<void>` | Hook called after a response is received |
| `onError` | `(ctx: { error, url }) => void \| Promise<void>` | Hook called when `fetch` throws |

### `PieRequestOptions<B, Q>` and `PieResponse<T, E>`

Each HTTP verb method accepts `PieRequestOptions`:

- `body?: B`: Plain objects serialize to JSON with `content-type: application/json`; `string`, `FormData`, `Blob`, `URLSearchParams`, `ArrayBuffer`, and `Uint8Array` pass through directly.
- `query?: Q`: Appended as URL search parameters (`undefined` and `null` values are omitted).
- `headers?: Record<string, string>`: Per-request headers overriding global `headers`.
- `baseUrl?: string`: One-off base URL override; cross-origin overrides skip global `headers`.
- `signal?: AbortSignal`: External cancellation signal.
- `timeoutMs?: number`: Per-request deadline combined with `signal` via `AbortSignal.any`.

Every call resolves to `PieResponse<T, E>`:

```ts
type PieResponse<T, E = unknown> = {
  data: T | null
  error: E | null
  status: number
  ok: boolean
  headers: Headers
  response: Response
}
```

## Retry and Backoff Options (`PieRetryOptions`)

`@dex/pie` retries failed attempts with exponential backoff and random jitter (`capped * jitter * Math.random()`, where `capped = clamp(minDelayMs * factor ** (attempt - 1), minDelayMs, maxDelayMs)`).

| Option | Type | Default | Description |
|---|---|---|---|
| `retries` | `number` | `2` | Maximum retry attempts after the initial request |
| `minDelayMs` | `number` | `150` | Minimum delay in milliseconds |
| `maxDelayMs` | `number` | `1500` | Maximum delay cap in milliseconds |
| `factor` | `number` | `2` | Exponential backoff multiplier |
| `jitter` | `number` | `0.2` | Jitter ratio applied to the capped delay |
| `methods` | `string[]` | `['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']` | HTTP methods eligible for automatic retry (`POST` and `PATCH` are excluded by default) |
| `retryOnStatuses` | `number[]` | `[408, 425, 429, 500, 502, 503, 504]` | Status codes retried when no custom `retryOn` is set |
| `retryOn` | `(ctx) => boolean` | Status/error check | Custom retry predicate receiving `{ attempt, method, response, error }` |

Aborted requests (`signal.aborted` or `AbortError`) are never retried.

## Code Generation

### `generateApi(options: GenerateApiOptions): Promise<string>`

Reads an OpenAPI 3.0/3.1 JSON or YAML specification (from a local path, HTTP/HTTPS URL up to 50 MB, or an in-memory object) and writes a TypeScript file containing component schema types, `ApiRoutes`, and a preconfigured `createApiClient(options?)` helper.

```ts
import { generateApi } from '@dex/pie'

await generateApi({
  spec: './openapi.yaml',
  outTs: '.dex/generated/api.ts',
  prefix: '/api',
  defaultBaseUrl: 'https://api.example.com',
})
```

### Generated `createApiClient(options?)`

The file generated by `generateApi` and `generatePieFromElysia` exports `ApiRoutes` and `createApiClient(options?: Partial<PieOptions>)`:

```ts
import { createApiClient } from '../.dex/generated/api'

export const api = createApiClient({
  headers: () => ({ Authorization: `Bearer ${getToken()}` }),
})
```

### `generatePieFromElysia(app, options: GeneratePieFromElysiaOptions): Promise<string>`

Fetches the OpenAPI JSON specification directly from an in-memory Elysia app via `app.handle()` (default `/openapi/json`) and writes a typed Pie client file, optionally adding a named alias export (`clientName`).

```ts
import { generatePieFromElysia } from '@dex/pie'
import { app } from './server'

await generatePieFromElysia(app, {
  openapiPath: '/openapi/json',
  outFile: '.dex/generated/api.ts',
  prefix: '/api',
  clientName: 'createMyApiClient',
})
```

### `treatyPie<App>(baseUrlOrOpts, maybeOpts?)`

Wraps `@elysiajs/eden`'s `treaty` client with `@dex/pie`'s `retry` backoff logic, `pieHeaders`, and `pieFetch` options for end-to-end Elysia monorepo type sharing.

## See Also

- [Typed API Client](../apis/typed-client): Full guide for `dex pie generate`, configuration, and client usage
