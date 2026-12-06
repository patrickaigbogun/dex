---
title: "Authentication"
description: "Add sessions, sign-in flows, and route protection with @dex/adapter-auth."
---

# Authentication

`@dex/adapter-auth` brings session management, authentication endpoints, and route protection into your Dex app without making you wire middleware or session lookups by hand on every route.

## 1. Enable and construct

Authentication usually pairs with a database, so enable both `db` and `auth` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: true,
  auth: true,
})
```

Run `dex construct`:

```bash
dex construct
```

Dex installs the required auth package, creates `config/adapters/auth.ts`, and adds `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` to `.env.example`.

## 2. Create the auth adapter

Create `lib/auth-server.ts` with `createAuthAdapter`:

```ts
import { createAuthAdapter } from '@dex/adapter-auth'

export const authAdapter = createAuthAdapter({
  basePath: '/auth', // mounted inside routes/api/index.ts under /api -> /api/auth/*
  secret: () => process.env.BETTER_AUTH_SECRET,
  baseURL: () => process.env.BETTER_AUTH_URL,
  emailAndPassword: {
    enabled: true,
  },
})
```

Like the other adapters, `secret` and `baseURL` accept getter functions so environment variables are resolved at request time. Because Dex already mounts `routes/api/index.ts` under `/api`, pass `basePath: '/auth'` when mounting inside `routes/api/index.ts` so endpoints live at `/api/auth/*` (the standalone default `'/api/auth'` is for mounting directly at the server root). When you are ready for database-backed sessions or OAuth providers, pass `database` and `plugins` directly into `createAuthAdapter`.

## 3. Mount endpoints and protect routes

Attach `authAdapter.elysiaPlugin()` in `routes/api/index.ts`. With `basePath: '/auth'` configured above, this plugin mounts your auth endpoints at `/api/auth/*`, resolves `session` on incoming requests, and registers the `requireAuth` option for routes (if you mount the plugin directly at the root Elysia server instead of inside `routes/api/index.ts`, omit `basePath` to use the `'/api/auth'` default):

```ts
// routes/api/index.ts
import { Elysia } from 'elysia'
import { authAdapter } from '../../lib/auth-server'

export const apiRoutes = () =>
  new Elysia()
    .use(authAdapter.elysiaPlugin())
    .get('/me', ({ session }) => ({ session }), {
      requireAuth: true,
    })
```

When a route declares `requireAuth: true` and the request does not carry a valid session, Dex responds with `401 Unauthorized` before your handler runs.

## 4. Check sessions in page loaders

Inside a page `loader()`, pass the incoming `request` to `authAdapter.getSession(request)`:

```ts
import type { LoaderContext } from '@dex/router'
import { authAdapter } from '../../lib/auth-server'

export async function loader({ request }: LoaderContext) {
  const session = await authAdapter.getSession(request)
  return { session }
}
```

## Custom providers

If you already have an authentication service or want a simple double in tests, pass `provider: { handler, getSession }` to `createAuthAdapter`. Your routes and loaders continue calling the same Dex methods.

## Next

Add file uploads and client persistence in [Storage](./storage).
