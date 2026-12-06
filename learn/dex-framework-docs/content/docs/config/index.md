---
title: "Config"
description: "Reference for Dex configuration files, typed helpers, and supported options."
---

# Config

Dex keeps configuration explicit and type-checked. A standard project splits its settings into focused files under `config/core/`, while smaller or custom setups can use a single `dex.config.ts` file at the project root.

## Modular `config/core/` Example

In a new Dex project, `config/core/index.ts` composes router, server, API, build, and plugin settings using helpers from `@dex/core`.

```ts
import {
  defineApiConfig,
  defineBuildConfig,
  defineConfig,
  defineRouterConfig,
  defineServerConfig,
} from '@dex/core'

const build = defineBuildConfig({
  mode: 'spa',
  renderStrategy: 'spa',
  outDir: 'build',
})

const router = defineRouterConfig({
  pagesDir: 'web/pages',
  layoutsDir: 'web/layouts',
  outRoutesTs: '.dex/generated/routes.ts',
  outRoutesJson: '.dex/generated/manifest.json',
  outLayoutsTs: '.dex/generated/layouts.ts',
})

const server = defineServerConfig({
  port: 7990,
  trustProxy: false,
  allowedHosts: ['example.com'],
  subdomains: {
    admin: '/admin',
    docs: '/docs',
  },
  fonts: {
    sans: {
      family: 'Inter',
      variable: '--font-sans',
      weights: '100..900',
      display: 'swap',
      provider: 'google',
    },
  },
  compression: true,
  csrf: true,
  logging: true,
})

const api = defineApiConfig({
  spec: 'https://api.example.com/openapi.json',
  url: 'https://api.example.com',
  outTs: '.dex/generated/api.ts',
  prefix: '/api',
})

export default defineConfig({
  ...build,
  ...server,
  ...router,
  ...api,
  build,
  server,
  router,
  api,
  plugins: [],
})
```

## Flat `dex.config.ts` Example

If you prefer a single file at the project root, flat keys are supported with the exact same options.

```ts
import type { DexCoreConfig } from '@dex/core'

export default {
  mode: 'spa',
  port: 7990,
  renderStrategy: 'spa',
  pagesDir: 'web/pages',
  layoutsDir: 'web/layouts',
  outRoutesTs: '.dex/generated/routes.ts',
  outRoutesJson: '.dex/generated/manifest.json',
  outLayoutsTs: '.dex/generated/layouts.ts',
  subdomains: {
    admin: '/admin',
  },
  fonts: {
    sans: 'Inter',
  },
  apiSpec: 'https://api.example.com/openapi.json',
  apiUrl: 'https://api.example.com',
  outApiTs: '.dex/generated/api.ts',
  apiPrefix: '/api',
  watchFiles: [],
  watchDirs: [],
} satisfies DexCoreConfig
```

## Build Options (`DexBuildConfig`)

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `mode` | `'spa'` | `'spa'` | Application routing mode (only `'spa'` is accepted by scaffolding) |
| `renderStrategy` | `'spa' \| 'ssg' \| 'ssr' \| 'isr' \| 'ppr'` | `'spa'` | Default page rendering strategy |
| `outDir` | `string` | `'build'` | Output directory for production builds |
| `target` | `string` | Bun default | Compilation target passed to the bundler |
| `minify` | `boolean` | `true` | Minify client output during production builds |
| `splitting` | `boolean` | `true` | Split client bundles by route and shared chunks |
| `sourcemap` | `boolean \| 'inline' \| 'external' \| 'linked' \| 'none'` | `'none'` | Sourcemap generation mode |

## Router Options (`DexRouterConfig`)

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `pagesDir` | `string` | `'web/pages'` | Directory containing route page components |
| `layoutsDir` | `string` | `'web/layouts'` | Directory containing layout components |
| `outRoutesTs` | `string` | `'.dex/generated/routes.ts'` | Output path for the generated TypeScript routes module |
| `outRoutesJson` | `string` | `'.dex/generated/manifest.json'` | Output path for the generated JSON route manifest |
| `outLayoutsTs` | `string` | `'.dex/generated/layouts.ts'` | Output path for the generated TypeScript layouts map |

## Server Options (`DexServerConfig`)

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `port` | `number` | `7990` | Default HTTP server port |
| `trustProxy` | `boolean` | `false` | Trust `X-Forwarded-*` headers when resolving hostnames |
| `allowedHosts` | `string[]` | `[]` | Allowed incoming host headers when checking requests |
| `subdomains` | `Record<string, string>` | `{}` | Map of subdomain labels to internal route prefixes |
| `fonts` | `DexFontsConfig` | `{}` | Google Fonts definitions injected into HTML and CSS |
| `compression` | `boolean \| { threshold?: number }` | `true` | Response compression with optional byte threshold |
| `csrf` | `boolean \| { secret?: string; cookieName?: string; headerName?: string; ignorePaths?: string[] }` | `false` | Opt-in CSRF protection settings (disabled by default) |
| `logging` | `boolean \| DexLoggerConfig` | `false` | Opt-in structured file and request logging (`level`, `format`, `file`, `dir`, `maxSizeBytes`, `maxFiles`, `captureConsole`, `logFetch`); when disabled, the concise console logger runs |
| `watchFiles` | `string[]` | `[]` | Extra files watched by dev live reload |
| `watchDirs` | `string[]` | `[]` | Extra directories watched by dev live reload |

## API and Pie Options (`DexApiConfig`)

Flat compatibility keys (`apiSpec`, `apiUrl`, `outApiTs`, `apiPrefix`) map directly to the nested `api` fields.

| Option | Flat Alias | Type | Default | Description |
|--------|------------|------|---------|-------------|
| `spec` | `apiSpec` | `string` | `undefined` | OpenAPI spec path or URL for `dex pie generate` |
| `url` | `apiUrl` | `string` | `undefined` | Default API base URL for client initialization |
| `outTs` | `outApiTs` | `string` | `'.dex/generated/api.ts'` | Output path for the generated API client |
| `prefix` | `apiPrefix` | `string` | `'/api'` | API path prefix stripped from the generated route tree |

## Adapter and Deploy Configs

Optional infrastructure and deployment settings live beside `config/core/`:

- `config/adapters/index.ts`: Uses `defineAdaptersConfig` to enable `db`, `auth`, `storage`, `mail`, `cache`, and `queue`.
- `config/deploy/index.ts`: Uses `defineDeployConfig` to enable `vercel`, `docker`, `cloudflare`, `netlify`, `railway`, and `render`.

Run `dex construct` after changing either file to scaffold per-adapter config files and install needed packages.

## Config File Resolution

When loading core configuration, Dex checks the project root for these files in order:

1. `config/core/index.ts`, `.js`, `.mjs`, `.json`
2. `dex.config.ts`, `.js`, `.mjs`, `.json`, `.cjs`
3. `config/dex.config.ts`, `.js`, `.mjs`, `.json`, `.cjs`

All relative paths in your configuration are resolved against the project root containing the config file.

## See Also

- [CLI Flags](../cli/flags): Command-line overrides
- [Environment Config](./environment): Server secrets and public client variables
- [Foreword](../foreword/): Design overview and how Dex layers configuration, adapters, and runtime code
