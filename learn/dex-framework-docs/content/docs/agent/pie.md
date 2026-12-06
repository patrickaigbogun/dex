---
title: "Pie"
description: "Agent reference for @dex/pie typed API client setup and OpenAPI route-tree generation."
---

# `@dex/pie` (Agent Reference)

`@dex/pie` provides Dex's typed HTTP client (`createPie`), Elysia server-type bridge (`treatyPie`), and OpenAPI TypeScript generator (`generateApi`).

## Key Locations

- Client runtime and retry logic: `framework/packages/pie/src/client.ts`, `framework/packages/pie/src/retry.ts`
- OpenAPI generator and parser: `framework/packages/pie/src/generator.ts`, `framework/packages/pie/src/openapi.ts`
- Treaty client bridge: `framework/packages/pie/src/treaty.ts`
- Typical userland client file: `lib/api.ts`

## Typical Workflow

Generate types from a local or remote JSON or YAML OpenAPI specification:

```bash
dex pie generate https://api.example.com/openapi.json --out .dex/generated/api.ts --prefix /api
```

Configure the client in `lib/api.ts`:

```ts
import { createPie } from '@dex/pie'
import type { ApiRoutes } from '../.dex/generated/api'

export const api = createPie<ApiRoutes>({
  prefix: '/api',
  headers: () => ({}),
})
```

## Key Behavior

- Safe default retries: only idempotent methods (`GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`) are retried automatically on transient errors, avoiding duplicate `POST` or `PATCH` writes.
- Path segment protection rejects `.`, `..`, `/`, and `\` values passed into dynamic route parameters.
- Cross-origin `baseUrl` overrides strip global authorization headers automatically unless explicitly provided per request.

## See Also

- [Typed API Client](../apis/typed-client): Full client options, hooks, and error handling
- [CLI Commands](../cli/): Running `dex pie generate`
- [CLI Flags](../cli/flags): Generator flags and defaults
