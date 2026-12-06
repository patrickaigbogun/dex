---
title: "Core"
description: "API reference for @dex/core configuration helpers, servers, build runner, plugins, macros, and logging."
---

# Core API Reference (`@dex/core`)

`@dex/core` provides project configuration helpers, development and production server factories, the build runner, plugin lifecycle hooks, Elysia route macros, and re-exported structured logging utilities from `@dex/server`.

## Configuration Helpers

### `defineConfig(config)` and `loadProjectConfig(rootDir?)`

Define and load normalized `DexCoreConfig` settings. `loadProjectConfig` searches `rootDir` (default `process.cwd()`) in order:

1. `config/core/index.{ts,js,mjs,json}`
2. `dex.config.{ts,js,mjs,json,cjs}`
3. `config/dex.config.{ts,js,mjs,json,cjs}`

```ts
// config/core/index.ts
import { defineConfig } from '@dex/core'

export default defineConfig({
  port: 7990,
  renderStrategy: 'ssr',
  server: {
    compression: true,
    csrf: true,
  },
})
```

Focused section helpers are also exported for modular files under `config/core/`:

- `defineRouterConfig(config: DexRouterConfig)`: Defines `pagesDir`, `layoutsDir`, `outRoutesTs`, `outRoutesJson`, and `outLayoutsTs`.
- `defineServerConfig(config: DexServerConfig)`: Defines `port`, `trustProxy`, `allowedHosts`, `watchFiles`, `watchDirs`, `subdomains`, `fonts`, `compression`, `csrf`, and `logging`.
- `defineApiConfig(config: DexApiConfig)`: Defines `spec`, `url`, `outTs`, and `prefix` for Pie codegen.
- `defineBuildConfig(config: DexBuildConfig)`: Defines `mode`, `renderStrategy`, `outDir`, `target`, `minify`, `splitting`, and `sourcemap`.
- `normalizeConfig(raw: DexCoreConfig)`: Normalizes flat and nested `DexCoreConfig` fields into a consistent shape.

### `defineAdaptersConfig(cfg)` and `loadAdaptersConfig(rootDir?)`

Define and load `config/adapters/index.{ts,js,mjs,json}` for `db`, `auth`, `storage`, `mail`, `cache`, and `queue`.

```ts
// config/adapters/index.ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: { driver: 'sqlite', url: () => process.env.DATABASE_URL },
  auth: true,
  cache: true,
})
```

- `getEnabledAdapters(cfg)`: Returns adapter names whose configured value is not `false`, `undefined`, or `null`.

### `defineDeployConfig(cfg)` and `loadDeployConfig(rootDir?)`

Define and load `config/deploy/index.{ts,js,mjs,json}` for `vercel`, `docker`, `cloudflare`, `netlify`, `railway`, and `render`.

```ts
// config/deploy/index.ts
import { defineDeployConfig } from '@dex/core'

export default defineDeployConfig({
  docker: true,
  vercel: true,
})
```

- `getEnabledDeployTargets(cfg)`: Returns enabled `DexDeployTarget` names from the deploy config.

## Servers and Build Runner

### `createDevServer(rootDir?, opts?)` and `startDevServer(rootDir?)`

- `createDevServer(rootDir?, opts?)`: Composes the Elysia development server with logging, dev console routes, API mounting (`routes/api/index.ts` or `routes/api.ts`), static assets, SSE reload (`/\_\_dev/reload`), SSR/loader rendering, and `onServer` plugin hooks. Serves an error overlay page if configuration or initialization fails.
- `startDevServer(rootDir?)`: Loads project config, creates the dev server, binds to `PORT` (or `config.port`, defaulting to `7990`) via `listenOnAvailablePort`, and registers graceful shutdown.

### `createProdServer(rootDirOrOpts?)` and `startProdServer(rootDirOrOpts?)`

- `createProdServer(rootDirOrOpts?)`: Composes the Elysia production server with compression, optional CSRF protection, API routes, `/assets/*`, SSG/SSR/ISR/PPR rendering, and `onServer` plugin hooks. Accepts a `rootDir` string or `ProdServerOptions` (`{ rootDir, config, apiModule, routes, layouts, GlobalLayout }`).
- `startProdServer(rootDirOrOpts?)`: Creates the production server, binds to an available port (default `7990`), and registers graceful shutdown handlers.

```ts
import { createProdServer, startProdServer } from '@dex/core'

// Compose without listening (useful for serverless adapters or tests)
const app = await createProdServer(process.cwd())

// Or start listening immediately
await startProdServer({ rootDir: process.cwd() })
```

### `runBuild(rootDir?)` and `runDev(rootDir?, opts?)`

- `runBuild(rootDir?)`: Loads project config, invokes `onBeforeBuild`, executes `dexBuild` from `@dex/dev`, and invokes `onAfterBuild` with `{ rootDir, buildDir }`.
- `runDev(rootDir?, opts?)`: Dynamically loads `@dex/dev` and starts `dexDev({ rootDir, noWatch: opts?.noWatch })`.

## Plugins

Plugins implement `DexPlugin` and run via `plugins` in `defineConfig`:

```ts
import { defineConfig, type DexPlugin } from '@dex/core'

const metricsPlugin: DexPlugin = {
  name: 'metrics',
  onGenerate({ rootDir }) {
    console.log('Generated routes in', rootDir)
  },
  onBeforeBuild({ rootDir }) {
    console.log('Starting build in', rootDir)
  },
  onAfterBuild({ rootDir, buildDir }) {
    console.log('Finished build in', buildDir)
  },
  onServer(app, { mode }) {
    return app.get('/healthz', () => ({ ok: true, mode }))
  },
}

export default defineConfig({
  plugins: [metricsPlugin],
})
```

### Plugin Hooks (`DexPluginHookName`)

| Hook | Arguments | Notes |
|---|---|---|
| `onGenerate` | `{ rootDir: string }` | Runs after route/layout generation |
| `onBeforeBuild` | `{ rootDir: string }` | Runs in `runBuild` before `dexBuild` |
| `onAfterBuild` | `{ rootDir: string; buildDir: string }` | Runs in `runBuild` after `dexBuild` completes |
| `onServer` | `(app, { rootDir: string; mode: 'dev' \| 'prod' })` | Runs after core routes mount; returning a new app replaces `app` |

- `runPluginHook(plugins, hookName, ...args)`: Executes a named hook across configured plugins in order.

## Macros and Web Handlers

- `dexMacros()`: Elysia plugin adding declarative route macros such as `cache: number | { maxAge: number; swr?: number }`, which sets `Cache-Control` headers on `2xx` responses.
- `mountWebHandler(app, prefix, handler)`: Mounts any Web Standard `(request: Request) => Response | Promise<Response>` handler onto an Elysia app at `prefix`.

## Logging

`@dex/core` re-exports structured logging utilities from `@dex/server`:

- `logger`: Default shared `DexLogger` instance.
- `createLogger(opts?: DexLoggerOptions)`: Creates a structured logger with `level`, `format` (`'pretty' | 'json'`), and file rotation options.
- `dexLoggerPlugin(opts?: DexLoggerPluginOptions)`: Elysia plugin for request IDs and request timing logs.
- `installConsoleCapture(log)`: Routes `console.*` calls into a `DexLogger`.
- `installFetchLogging(log)`: Logs outgoing `fetch()` calls with status and duration.

```ts
import { createLogger, logger } from '@dex/core'

const appLogger = createLogger({ level: 'info', format: 'json' })
appLogger.info('Server initialized')
logger.debug('Using shared logger')
```

## See Also

- [Server](./server): Full `@dex/server` middleware and rendering reference
- [Dev](./dev): Underlying build and watcher tasks in `@dex/dev`
- [Adapters](./adapters): Runtime and deploy adapter packages
