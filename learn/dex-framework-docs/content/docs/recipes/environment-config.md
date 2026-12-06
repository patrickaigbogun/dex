---
title: "Environment Config"
description: "Manage server secrets and public client environment variables across development and production."
---

# Environment-Specific Config

Every application needs a clean boundary between settings that belong on the server and values that are safe to ship to the browser. Database URLs and signing keys should never leave the server, while a public site name or analytics key may be needed inside your React components.

Dex handles that boundary automatically based on variable prefixes.

## Public vs Server Variables

When Dex builds your frontend or runs in development (`dex start` and `dex build`), it reads `.env` and `process.env` and makes any variable starting with one of these prefixes available to client components:

- `PUBLIC_*`
- `NEXT_PUBLIC_*`
- `VITE_*`

Every other variable stays strictly on the server and is read at runtime by your API routes, loaders, and adapters.

## Example `.env`

```dotenv
PORT=7990
DATABASE_URL=postgres://localhost:5432/myapp
API_URL=https://api.example.com
PUBLIC_SITE_NAME=My Dex App
NEXT_PUBLIC_ANALYTICS_ID=UA-XXXXX
```

In this file:

- `PORT`, `DATABASE_URL`, and `API_URL` remain server-only.
- `PUBLIC_SITE_NAME` and `NEXT_PUBLIC_ANALYTICS_ID` are exposed to browser code.

## Reading Variables in Pages and Routes

Inside a client page component, only prefixed variables are defined:

```tsx
// web/pages/index.tsx
const siteName = process.env.PUBLIC_SITE_NAME

export default function Home() {
  return (
    <main>
      <h1>{siteName}</h1>
    </main>
  )
}
```

Remember that `PUBLIC_*`, `NEXT_PUBLIC_*`, and `VITE_*` values are baked into the client bundle during `dex build`. If you change one of these values for production, rebuild with `dex build` before deploying. Server-only variables are read fresh each time `dex start -p` or `./server` starts.

## Using `getPublicEnvDefines()` Directly

If you are maintaining a custom build or server script, you can inspect the same public environment variables with `getPublicEnvDefines()` from `@dex/server`:

```ts
import { getPublicEnvDefines } from '@dex/server'

const defines = getPublicEnvDefines()
```

## See Also

- [Config Schema](../reference/config-schema): Configuring your app in `config/core/`.
- [Watch Process](../dev/watch-process): How `dexDev` and `dexBuild` handle development and production builds.
