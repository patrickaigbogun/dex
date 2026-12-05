---
title: "Troubleshooting"
description: "Diagnose and fix common runtime, build, and routing issues in Dex applications."
---

# Troubleshooting

When an app refuses to start, a route fails to match, or a build stops halfway through, it helps to have a clear checklist. These guides cover the most common snags you may meet while building and shipping a Dex project.

## Guides

- [Common Errors](./common-errors): Port conflicts, missing routes, `<Link>` errors, and TypeScript issues.
- [Path Issues](./path-issues): Refresh 404s, configuration paths, dynamic parameters, and catch-all route precedence.
- [Build Failures](./build-issues): Syntax errors, missing dependencies, CSS issues, and large build folders.

## Quick Checks

| Symptom | First thing to try |
|---|---|
| Port already in use | Set `PORT=7991 dex start` or update `config/core/server.ts` |
| Routes not updating | Restart `dex start` or run `bunx dex-router generate` |
| Layout not showing | Check file names and exports in `web/layouts/` |
| 404 on browser refresh | Ensure SPA fallback is active and `DEX_API_ONLY` is not set |

## Still Stuck?

If your issue is not listed here, check `logs/dex.log` for request and server details, or open an issue on [GitHub](https://github.com/patrickaigbogun/dex/issues).
