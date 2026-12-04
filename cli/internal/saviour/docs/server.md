# Server Primitives (`@dex/server`)

`@dex/server` provides hardened Elysia plugins and runtime utilities.

## Key Plugins & Helpers

- `dexAssetsRoute({ assetsDir })`: serves `/assets/*` with path-traversal protection and immutable cache headers in production.
- `dexSpaFallback(...)`: serves SSG HTML, SSR/ISR/PPR rendering, `<head>` metadata injection (`Bun.HTMLRewriter`), Google variable fonts (`injectGoogleFonts`), and canonical `308` subdomain redirects.
- `dexCsrf(options?)`: double-submit cookie-to-header CSRF protection backed by `Bun.CSRF` with constant-time comparison (`timingSafeEqual`) and automatic `Secure` flag on HTTPS.
- `dexCompression(options?)`: Zstd (`Bun.zstdCompressSync`) and Gzip (`Bun.gzipSync`) response compression (enabled by default in production).
- `dexDevReloadRouter` & `dexDevConsoleRouter`: SSE live reload (`/__dev/reload`) and dev browser console forwarding.
- `dexMacros`: declarative Elysia route caching macros.
- `mountWebHandler`: mount Web Standard `(req: Request) => Response` handlers on Elysia.

## Security & Networking

- `server.allowedHosts` and `server.trustProxy` validate `Host` / `X-Forwarded-Host` headers.
- Set `DEX_API_ONLY=1` when running `./build/server` to disable SPA fallback and serve API routes only.
