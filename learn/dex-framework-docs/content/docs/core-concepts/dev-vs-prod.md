---
title: "Dev vs Production"
description: "Key differences between running dex start in development and dex start -p in production."
---

# Dev vs Production

Dex optimizes for instant feedback during development (`dex start`) and hardened performance in production (`dex start -p`).

## Side-by-Side Comparison

| Capability | Development (`dex start`) | Production (`dex start -p`) |
|---|---|---|
| **Server execution** | Runs directly from TypeScript source | Executes the compiled `build/server` binary |
| **Asset caching** | Disabled (`Cache-Control: no-store`) | Immutable (`public, max-age=31536000, immutable`) with `?v=<hash>` URLs |
| **Live reload** | Active via SSE (`/__dev/reload`) | Disabled |
| **Dev console forwarding** | Forwards browser console logs and uncaught errors to your terminal | Disabled |
| **Error responses** | Detailed terminal output and browser error overlay with fix hints | Sanitized generic error pages without stack trace leaks |
| **Response compression** | Disabled by default unless configured | Zstd and Gzip compression enabled by default (`server.compression`) |
| **Logs** | Colorized pretty output at `debug` level by default | Structured JSON output at `info` level by default, with rotating `logs/dex.log` when `server.logging` is enabled |
| **CSRF on dev endpoints** | `/__dev/` endpoints exempt in non-production | Strict CSRF verification enforced across mutating routes when `server.csrf` is enabled |

## Port Selection

Both modes read `PORT` from the environment or `server.port` in `config/core/server.ts` (default `7990`). If the configured port is busy, Dex automatically selects the next available port and logs the active URL.

## Skipping Watchers in Development

If you want to run the development server without file watchers (for example in a custom process manager), pass `--no-watch`:

```bash
dex start --no-watch
```

## Next

Explore the [Router](../router/) section to master dynamic routes, nested layouts, loaders, and navigation hooks.
