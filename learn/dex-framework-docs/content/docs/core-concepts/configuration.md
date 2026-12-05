---
title: "Configuration"
description: "Organize Dex core, adapter, and deployment settings in config/core/, config/adapters/, and config/deploy/."
---

# Configuration

Rather than spreading configuration across half a dozen root files, Dex keeps all project settings inside a single typed `config/` directory. Every part of your app has an obvious place to live:

```text
config/
├── core/
│   ├── index.ts       # Combines router, server, api, build, and plugins
│   ├── router.ts      # Pages, layouts, and generated output paths
│   ├── server.ts      # Port, subdomains, fonts, CSRF, compression, logging
│   ├── api.ts         # API prefix and typed client generation settings
│   └── build.ts       # Default render strategy and build output options
├── adapters/
│   └── index.ts       # Optional db, auth, storage, mail, cache, queue
└── deploy/
    └── index.ts       # Optional vercel, docker, cloudflare, netlify, railway, render
```

## Core Configuration (`config/core/`)

Each module in `config/core/` focuses on one concern, and `config/core/index.ts` brings them together. Dex exports typed helpers from `@dex/core` so your editor checks every option as you write it: `defineConfig`, `defineRouterConfig`, `defineServerConfig`, `defineApiConfig`, and `defineBuildConfig`.

### `config/core/build.ts`

Sets the default rendering strategy and output directory:

```ts
import { defineBuildConfig } from '@dex/core'

export default defineBuildConfig({
  mode: 'spa',
  renderStrategy: 'spa', // 'spa' | 'ssg' | 'ssr' | 'isr' | 'ppr'
  outDir: 'build',
})
```

### `config/core/server.ts`

Controls server runtime behavior, subdomains, fonts, compression, CSRF protection, and logging:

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

Defines where pages and layouts live and where Dex writes generated route manifests:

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

Sets your API route prefix and generated API output path:

```ts
import { defineApiConfig } from '@dex/core'

export default defineApiConfig({
  apiPrefix: '/api',
  outApiTs: '.dex/generated/api.ts',
})
```

## Adapter Configuration (`config/adapters/index.ts`)

Enable only the infrastructure capabilities your project needs using `defineAdaptersConfig`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: true,
  auth: true,
  cache: true,
})
```

After updating this file, run `dex construct`. Dex installs the required dependencies, scaffolds per-adapter config files such as `config/adapters/db.ts`, and adds any missing variables to `.env.example` without overwriting files you have already customized. See [Adapters](../adapters/) for the full walkthrough.

## Deploy Configuration (`config/deploy/index.ts`)

Declare the deployment targets your app supports with `defineDeployConfig`:

```ts
import { defineDeployConfig } from '@dex/core'

export default defineDeployConfig({
  docker: true,
  vercel: true,
})
```

Running `dex construct` scaffolds typed override files in `config/deploy/<target>.ts`.

## Plugins

You can register lifecycle plugins in `config/core/index.ts` to hook into `onGenerate`, `onBeforeBuild`, `onAfterBuild`, and `onServer`:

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

Read [Build Process](./build-process) to see what `dex build` produces when preparing your app for production.
