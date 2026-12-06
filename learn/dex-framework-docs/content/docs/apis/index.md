---
title: "APIs"
description: "Write backend endpoints in routes/api/index.ts, validate inputs with @dex/validation, call them with a typed client, and run API-only deployments."
---

# APIs

Dex gives your project an integrated Elysia backend alongside your frontend routes. Endpoints live under `routes/api/`, validate inputs with `@dex/validation`, and can be consumed from the browser or another service with full TypeScript types.

## Writing Endpoints (`routes/api/index.ts`)

Dex automatically looks for `routes/api/index.ts` and mounts its exported router at `/api` (configurable via `api.prefix` in `config/core/api.ts`).

As your backend grows, keep `routes/api/index.ts` as a small composition file and split resource handlers into separate modules:

```ts
// routes/api/tasks.ts
import { Elysia } from 'elysia'

const tasks = [
  { id: 1, title: 'Ship v1', done: false },
]

export const taskRoutes = new Elysia({ prefix: '/tasks' })
  .get('/', () => tasks)
  .get('/:id', ({ params, set }) => {
    const task = tasks.find((t) => t.id === Number(params.id))
    if (!task) {
      set.status = 404
      return { error: 'Task not found' }
    }
    return task
  })
```

```ts
// routes/api/index.ts
import { Elysia } from 'elysia'
import { taskRoutes } from './tasks'

export const apiRoutes = () =>
  new Elysia({ prefix: '/v1' })
    .get('/health', () => ({ ok: true }))
    .use(taskRoutes)

export type Api = ReturnType<typeof apiRoutes>
```

With the default `/api` mount prefix and `/v1` group prefix, `/health` is served at `/api/v1/health` and `/tasks` at `/api/v1/tasks`.

## Validating Requests with `@dex/validation`

`@dex/validation` provides a lightweight `v` schema builder along with `validateBody`, `validateQuery`, `validateParams`, and `dexValidate` middleware. It also accepts any Standard Schema v1 library (such as Zod v4, Valibot, or ArkType) or Zod-like schema.

Use `dexValidationErrorHandler()` once on your root API router so failed validations automatically return a clean HTTP `422` response with `{ error: 'Validation failed', issues }`:

```ts
// routes/api/users.ts
import { Elysia } from 'elysia'
import {
  dexValidationErrorHandler,
  v,
  validateBody,
  validateParams,
  validateQuery,
} from '@dex/validation'

const listQuerySchema = v.object({
  page: v.coerce.number({ min: 1, int: true }).default(1),
  limit: v.coerce.number({ min: 1, max: 100, int: true }).default(20),
})

const userParamsSchema = v.object({
  id: v.coerce.number({ min: 1, int: true }),
})

const createUserBodySchema = v.object({
  name: v.string({ min: 2, max: 80 }),
  email: v.string({ min: 5, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }),
  role: v.enum(['member', 'admin']).default('member'),
})

export const userRoutes = new Elysia({ prefix: '/users' })
  .use(dexValidationErrorHandler())
  .get('/', ({ query }) => {
    const { page, limit } = validateQuery(listQuerySchema, query)
    return { page, limit, items: [] }
  })
  .get('/:id', ({ params }) => {
    const { id } = validateParams(userParamsSchema, params)
    return { id }
  })
  .post('/', ({ body, set }) => {
    const input = validateBody(createUserBodySchema, body)
    set.status = 201
    return { id: 1, ...input }
  })
```

You can also validate `params`, `query`, and `body` together as route middleware using `dexValidate({ params, query, body })`, which attaches a typed `validated` object to the handler context.

## Calling Endpoints with Full Type Safety

Once your endpoints are in place, use `@dex/pie` from your frontend pages or scripts instead of writing untyped `fetch` calls by hand:

- **From an OpenAPI spec**: Run `dex pie generate` to emit typed `ApiRoutes` and call endpoints via `createPie<ApiRoutes>()`.
- **Within the same workspace**: Export `export type Api = ReturnType<typeof apiRoutes>` from `routes/api/index.ts` and wrap it with `treatyPie<Api>()` from `@dex/pie/treaty`.

```ts
import { treatyPie } from '@dex/pie/treaty'
import type { Api } from '../routes/api'

export const api = treatyPie<Api>('/')

// Fully typed path, query, body, and response
const res = await api.api.v1.users.post({
  name: 'Alice',
  email: 'alice@example.com',
})
```

See [Typed API Client](./typed-client) for OpenAPI codegen, retry policies, timeouts, and cross-origin safety.

## Running in API-Only Mode (`DEX_API_ONLY=1`)

When deploying a backend separately from your frontend, or running an API-only service, set `DEX_API_ONLY=1` (or `DEX_API_ONLY=true`) in the runtime environment:

```bash
DEX_API_ONLY=1 dex start -p
```

Or when running the compiled production binary directly:

```bash
cd build
DEX_API_ONLY=1 NODE_ENV=production ./server
```

In API-only mode:

- Routes under `/api/*` run normally.
- Static asset serving (`/assets/*`) and frontend HTML fallback (`/` and page routes) are disabled, returning `404`.
- The server avoids loading frontend route manifests and HTML shells, keeping memory usage small.

## Next

- [Typed API Client](./typed-client): Generate clients from OpenAPI specs and configure retries, file uploads, and `treatyPie`.
- [Security](../security/): Protect API mutations with CSRF verification, trusted hosts, and response compression.
