# Dex Pie (`@dex/pie`)

`@dex/pie` is Dex's typed route-tree HTTP client and OpenAPI 3.x code generator.

## Generate from OpenAPI Spec

```bash
dex pie generate https://api.example.com/openapi.json --out .dex/generated/api.ts --prefix /api
```

Reads `api.spec`, `api.outTs`, `api.prefix`, and `api.url` from `config/core/api.ts` (or `dex.config.ts`) if flags are omitted. Supports both JSON and YAML specs.

## Generate Directly from Elysia

```ts
import { generatePieFromElysia, treatyPie } from '@dex/pie'
```

- `generatePieFromElysia(app, options)`: generates a typed Pie route tree directly from an Elysia instance.
- `treatyPie(options)`: fluent typed client wrapper with lifecycle hooks (`onRequest`, `onResponse`, `onError`), automatic retries on idempotent requests, and cancellation safety.

## Client Usage

```ts
import { createPie } from '@dex/pie'

const pie = createPie({ baseUrl: '/api' })
const user = await pie.users('42').get()
```
