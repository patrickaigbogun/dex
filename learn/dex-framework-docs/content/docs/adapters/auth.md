---
title: "Authentication (Better Auth)"
description: "Integrate Better Auth into Elysia routes and protect endpoints with session derivation and requireAuth."
---

# Authentication (Better Auth)

`@dex/adapter-auth` provides first-class **Better Auth** integration with lazy configuration, automatic Elysia route mounting, global `session` derivation, and a declarative `requireAuth` macro.

## 1. Enable and Construct

Enable `auth` in `config/adapters/index.ts`:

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

This installs `better-auth`, scaffolds `config/adapters/auth.ts`, and adds `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` to `.env.example`.

## 2. Create the Auth Adapter

Create `lib/auth-server.ts` using `createAuthAdapter`:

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

Pass `database` (for example your Drizzle adapter setup from Better Auth) and `plugins` directly in `createAuthAdapter` whenever you need database-backed sessions or OAuth providers.

## 3. Mount on Your Elysia API and Protect Routes

Attach `authAdapter.elysiaPlugin()` in `routes/api/index.ts`. It mounts Better Auth's endpoints at `basePath` (`/api/auth` by default), resolves `session` on incoming requests, and adds the `requireAuth` macro:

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

When `requireAuth: true` is set on a route and no active session exists, Dex automatically responds with `401 Unauthorized`.

## 4. Check Sessions in Server Loaders

Inside a page `loader()`, call `authAdapter.getSession(request)`:

```ts
import type { LoaderContext } from '@dex/router'
import { authAdapter } from '../../lib/auth-server'

export async function loader({ request }: LoaderContext) {
  const session = await authAdapter.getSession(request)
  return { session }
}
```

## Custom Providers

To supply your own authentication provider or a test double, pass `provider: { handler, getSession }` to `createAuthAdapter`.

## Next

Add file uploads and client persistence in [Storage](./storage).
