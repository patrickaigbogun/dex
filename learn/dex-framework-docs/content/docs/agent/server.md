---
title: "Server"
description: "Agent reference for @dex/server helpers, rendering fallback, security defaults, and logging."
---

# `@dex/server` (Agent Reference)

`@dex/server` provides the HTTP route helpers, page rendering fallback, security middleware, Google Fonts injection, and structured logger used in development and production.

## Key Locations

- Main server helpers: `framework/packages/server/src/index.ts`
- Rendering and head metadata: `framework/packages/server/src/render.ts`
- Google Fonts helpers: `framework/packages/server/src/fonts.ts`
- Security and compression: `framework/packages/server/src/csrf.ts`, `framework/packages/server/src/compression.ts`
- Structured logging: `framework/packages/server/src/logger.ts`
- Environment and port helpers: `framework/packages/server/src/env.ts`, `framework/packages/server/src/port.ts`

## Core Exports

- `dexAssetsRoute`: Serves `/assets/*` with path traversal protection and dev or production cache headers.
- `dexSpaFallback`: Serves pre-rendered SSG HTML, handles SSR, ISR, and PPR routes, answers `/__dex/data` loader calls, applies subdomain prefixes, enforces `allowedHosts` and `trustProxy`, and injects Google Fonts and `<head>` metadata.
- `dexDevReloadRouter`: Streams file change reload events to the browser during development.
- `dexPrettyLogger` and `dexLoggerPlugin`: Log HTTP requests with request IDs, durations, and optional rotation to `logs/dex.log`.
- `dexCsrf` and `dexCompression`: Opt-in double-submit cookie and header CSRF validation (enabled via `server.csrf`) and Zstd or Gzip response compression.

## Notes for Agents

- Do not bypass `allowedHosts` or path normalization checks when modifying asset or fallback handlers.
- Check `logs/dex.log` when debugging runtime failures, failed `fetch()` calls, or forwarded browser errors.

## See Also

- [Rendering Guide](../rendering/): Rendering modes, server loaders, and request handling
- [Logging Guide](../logging/): Structured logging and request correlation
- [Server Package Reference](../packages/server): Full API signatures and options
- [Routing Guide](../routing/): Page metadata and loader integration
