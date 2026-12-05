---
title: "Dev vs Production"
description: "Key differences between running dex start in development and dex start -p in production."
---

# Dev vs Production

Dex separates local work from live traffic so you get fast feedback while writing code and strict, predictable defaults when running in production.

## Side-by-Side Comparison

| Capability | Development (`dex start`) | Production (`dex start -p`) |
|---|---|---|
| **Server execution** | Runs directly from your project source | Runs the compiled `build/server` executable |
| **Asset caching** | Disabled (`Cache-Control: no-store`) | Immutable (`public, max-age=31536000, immutable`) with `?v=<hash>` URLs |
| **Live reload** | Active while editing files | Disabled |
| **Browser log forwarding** | Forwards browser console logs and uncaught errors to your terminal | Disabled |
| **Error responses** | Detailed terminal output and browser error overlay with fix hints | Sanitized generic error pages without stack trace details |
| **Response compression** | Disabled by default unless configured | Enabled by default via `server.compression` |
| **Logs** | Colorized readable output at `debug` level by default | Structured JSON output at `info` level by default, with rotating `logs/dex.log` files when `server.logging` is enabled |
| **CSRF checks** | Development reload routes are exempt | Strict CSRF verification enforced across mutating routes when `server.csrf` is enabled |

## Port Selection

Both modes read `PORT` from your environment or `server.port` in `config/core/server.ts`, which defaults to `7990`. If that port is already in use, Dex selects the next available port and prints the active URL in your terminal.

## Skipping Watchers in Development

If you want to run the development server without file watchers, for example under your own process manager, pass `--no-watch`:

```bash
dex start --no-watch
```

## Next

Explore the [Router](../router/) section to dive deeper into dynamic routes, nested layouts, server loaders, and navigation hooks.
