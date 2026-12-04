---
title: "Configuration"
description: "Organize Dex core, adapter, and deployment settings in config/core/, config/adapters/, and config/deploy/."
---

# Configuration

Dex uses a modular `config/` directory with full TypeScript type checking. Every area of your application has a clear home:

```text
config/
├── core/
│   ├── index.ts       # Combines router, server, api, build, and plugins
│   ├── router.ts      # Pages, layouts, and generated output paths
│   ├── server.ts      # Port, subdomains, fonts, CSRF, compression, logging
│   ├── api.ts         # API prefix and Pie OpenAPI codegen settings
│   └── build.ts       # Default render strategy and build options
├── adapters/
│   └── index.ts       # Optional db, auth, storage, mail, cache, queue
└── deploy/
    └── index.ts       # Optional vercel, docker, cloudflare, netlify, railway, render
```

## Core Configuration (`config/core/`)

Each file in `config/core/` exports a focused configuration object, and `config/core/index.ts` composes them together. You can use typed helpers from `@dex/core` such as `defineConfig`, `defineRouterConfig`, `defineServerConfig`, `defineApiConfig`, and `defineBuildConfig`.

### `config/core/build.ts`

```ts
import { defineBuildConfig } from '@dex/core'

export default defineBuildConfig({
  mode: 'spa',
  renderStrategy: 'spa', // 'spa' | 'ssg' | 'ssr' | 'isr' | 'ppr'
  outDir: 'build',
})
```

### `config/core/server.ts`

```ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  port: 7990,
  trustProxy: false,
  allowedHosts: ['example.com', 'app.example.com'],
  subdomains: {
    docs: '/docs',
    app: '/dashboard',
  },
  fonts: {
    sans: 'Inter',
    mono: { family: 'JetBrains Mono', weights: '100..800' },
  },
  compression: true,
  csrf: {
    ignorePaths: ['/api/webhooks/'],
  },
  logging: {
    level: 'info',
    file: true,
    captureConsole: true,
    logFetch: true,
  },
})
```

### `config/core/router.ts`

```ts
import { defineRouterConfig } from '@dex/core'

export default defineRouterConfig({
  pagesDir: 'web/pages',
  layoutsDir: 'web/layouts',
  outRoutesTs: '.dex/generated/routes.ts',
  outRoutesJson: '.dex/generated/manifest.json',
  outLayoutsTs: '.dex/generated/layouts.ts',
})
```

### `config/core/api.ts`

```ts
import { defineApiConfig } from '@dex/core'

export default defineApiConfig({
  apiPrefix: '/api',
  outApiTs: '.dex/generated/api.ts',
})
```

## Adapter Configuration (`config/adapters/index.ts`)

Enable only the infrastructure your app needs using `defineAdaptersConfig`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: true,
  auth: true,
  cache: true,
})
```

Then run `dex construct` to install the required packages (`drizzle-orm`, `drizzle-kit`, `better-auth`, etc.), scaffold per-adapter config files like `config/adapters/db.ts` and `drizzle.config.ts`, and append missing keys to `.env.example`. See [Adapters](../adapters/) for full details.

## Deploy Configuration (`config/deploy/index.ts`)

Declare your deployment targets using `defineDeployConfig`:

```ts
import { defineDeployConfig } from '@dex/core'

export default defineDeployConfig({
  docker: true,
  vercel: true,
})
```

Running `dex construct` scaffolds typed override stubs in `config/deploy/<target>.ts`.

## Plugins

Add lifecycle plugins in `config/core/index.ts` to hook into `onGenerate`, `onBeforeBuild`, `onAfterBuild`, and `onServer`:

```ts
import { defineConfig } from '@dex/core'
import router from './router'
import server from './server'
import api from './api'
import build from './build'

export default defineConfig({
  ...build,
  ...server,
  ...router,
  ...api,
  router,
  server,
  api,
  build,
  plugins: [
    {
      name: 'custom-headers',
      onServer(app) {
        return app.onRequest(({ set }: any) => {
          set.headers['x-powered-by'] = 'Dex'
        })
      },
    },
  ],
})
```

## Next

Read [Build Process](./build-process) to see what `dex build` produces for production.
