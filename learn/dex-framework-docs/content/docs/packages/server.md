---
title: "Server Exports"
description: "Helpers, middleware, metadata utilities, and server utilities exported by @dex/server."
---

# Server Exports

`@dex/server` provides the HTTP helpers, rendering utilities, security middleware, and structured logger that power a Dex server in development and production.

## `dexAssetsRoute`

Serves static files from your assets directory under `/assets/*` with path traversal guards and environment-appropriate cache headers.

```ts
import { dexAssetsRoute } from '@dex/server'

app.use(
  dexAssetsRoute({
    assetsDir: 'web/public/assets',
    cacheControlProd: 'public, max-age=31536000, immutable',
    cacheControlDev: 'no-store',
  }),
)
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `assetsDir` | `string` | Required | Path to the directory containing static assets |
| `cacheControlProd` | `string` | `'public, max-age=31536000, immutable'` | Cache header sent in production |
| `cacheControlDev` | `string` | `'no-store'` | Cache header sent in development |

## `dexSpaFallback`

Handles frontend routes by serving pre-rendered SSG HTML, executing SSR, ISR, and PPR routes, answering `/__dex/data` loader requests, or falling back to `index.html` with injected head metadata and Google Fonts.

```ts
import { dexSpaFallback } from '@dex/server'

app.use(
  dexSpaFallback({
    indexHtmlPath: 'build/index.html',
    ssgDir: 'build/__ssg',
    subdomains: { admin: '/admin' },
    trustProxy: true,
    allowedHosts: ['example.com'],
    fonts: {},
    resolveHead: async ({ pathname }) => ({ title: `App | ${pathname}` }),
  }),
)
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `indexHtmlPath` | `string` | Required | Path to the base `index.html` file |
| `ssgDir` | `string` | `undefined` | Optional directory containing pre-rendered SSG HTML files |
| `subdomains` | `Record<string, string>` | `{}` | Map of subdomain names to internal route prefixes |
| `trustProxy` | `boolean` | `false` | Trust `X-Forwarded-*` headers when resolving hostnames |
| `allowedHosts` | `string[]` | `[]` | Allowed incoming host headers |
| `fonts` | `DexFontsConfig` | `{}` | Google Fonts specification |
| `injectDevConsole` | `boolean` | `false` | Inject the development console bridge script into HTML |
| `resolveHead` | `Function` | `undefined` | Async resolver for per-request `<head>` metadata |
| `renderRoute` | `Function` | `undefined` | Custom handler for SSR, ISR, and PPR route rendering |
| `loadRouteData` | `Function` | `undefined` | Handler for `/__dex/data` client navigation loader requests |

## `dexDevReloadRouter`

Watches built client assets in development and notifies open browser tabs over SSE when files change.

```ts
import { dexDevReloadRouter } from '@dex/server'

app.use(
  dexDevReloadRouter({
    watchDirs: ['web/public/assets'],
    watchFiles: ['web/public/assets/client.js'],
    pollIntervalMs: 250,
  }),
)
```

## `dexPrettyLogger`

Attaches readable request and response logging to your server routes.

```ts
import { dexPrettyLogger } from '@dex/server'

app.use(
  dexPrettyLogger({
    ignore: (pathname) => pathname.startsWith('/__dev'),
    includeQuery: false,
  }),
)
```

## Security and Compression

### `dexCsrf(opts?: DexCsrfOptions)`

Enables double-submit cookie and header CSRF token verification backed by `Bun.CSRF`, with optional `secret`, `cookieName`, `headerName`, and `ignorePaths` overrides. Safe HTTP methods issue or refresh the CSRF cookie, and mutating methods require a matching token in the request header.

### `dexCompression(opts?: DexCompressionOptions)`

Compresses eligible HTTP responses using Zstd or Gzip based on client `Accept-Encoding` headers and an optional size `threshold`.

## Structured Logging

### `createLogger(opts?: DexLoggerOptions): DexLogger`

Creates a structured logger supporting pretty or JSON formatting, log levels (`'debug' | 'info' | 'warn' | 'error'`), and rotating log files under `logs/`.

### `dexLoggerPlugin(opts?: DexLoggerPluginOptions)`

Attaches request IDs and structured request timing logs to Elysia routes.

### `logger`

Default shared `DexLogger` instance used across Dex server internals.

### `installConsoleCapture(log: DexLogger): () => void`

Captures `console.*` output and routes it into the structured logger.

### `installFetchLogging(log: DexLogger): () => void`

Logs outgoing `fetch()` calls with status codes and durations.

## Head Meta, Rendering, and Google Fonts

### `injectHeadMeta(html: string, meta: DexHeadMeta): string`

Injects `<title>`, description, Open Graph, and Twitter card meta tags into an HTML string.

### `createDexRenderer(opts: DexRendererOptions)`

Builds the route renderer and loader dispatcher used for `ssr`, `isr`, and `ppr` pages.

### `IsrCache`

In-memory stale-while-revalidate HTML cache used by ISR routes.

### `escapeJsonForScript(data: unknown): string`

Safely serializes JSON data for embedding inside inline `<script>` tags.

### `buildGoogleFontsUrl(fonts: DexFontsConfig): string | null`

Builds a Google Fonts CSS2 stylesheet URL from your font configuration.

### `injectGoogleFonts(html: string, fonts?: DexFontsConfig): string`

Injects preconnect links, the Google Fonts stylesheet, and `:root` CSS variables into HTML.

### `generateFontThemeCss(fonts: DexFontsConfig): string`

Generates a Tailwind v4 `@theme` CSS block for configured fonts.

## Environment and Port Utilities

### `getPublicEnvDefines(opts?: string | DexPublicEnvOptions): string[]`

Reads `.env` and `process.env` for `PUBLIC_*`, `NEXT_PUBLIC_*`, and `VITE_*` variables and returns `--define` flags for client bundling.

### `getPublicEnvDefineMap(opts?: string | DexPublicEnvOptions): Record<string, string>`

Returns the same public environment variables as a key-value map.

### `isPortAvailable(port: number): Promise<boolean>`

Checks whether a TCP port can be bound on the current host.

### `findAvailablePort(startPort: number, maxAttempts?: number): Promise<number>`

Finds the first open port starting from `startPort`.

### `listenOnAvailablePort(...)` and `registerGracefulShutdown(app)`

Binds the server to the first open port and registers clean `SIGINT` and `SIGTERM` shutdown handlers.

## See Also

- [Rendering](../rendering/): Server loaders, rendering modes, and page delivery
- [APIs](../apis/): Backend endpoints and request handling
- [Security](../security/): CSRF protection, allowed hosts, and security defaults
- [Logging](../logging/): Structured request and application logging
- [Production Deployment](../deployment/production-build): Compiling and running `build/server`
