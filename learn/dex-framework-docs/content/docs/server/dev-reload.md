---
title: "Dev Reload"
description: "Automatically refresh the browser during development when built client scripts or stylesheets change."
---

# Dev Reload

`dexDevReloadRouter` exposes a Server-Sent Events (SSE) endpoint at `/__dev/reload` so the browser refreshes automatically whenever your client bundle or CSS changes during development.

## How It Works

1. The browser opens an `EventSource('/__dev/reload')` connection included in `web/public/index.html`.
2. `dexDevReloadRouter` monitors `watchDirs` for `.js` and `.css` changes and checks `watchFiles` using file watchers alongside an mtime polling interval.
3. When an asset changes (debounced by `100ms`), the server sends an SSE `reload` event (`event: reload\ndata: now\n\n`).
4. The browser receives the `reload` event and calls `location.reload()`.

In production (`NODE_ENV === 'production'`), `/__dev/reload` returns `404 Not found` immediately and starts no file watchers.

## Configuration

```ts
import { dexDevReloadRouter } from '@dex/server'

app.use(
  dexDevReloadRouter({
    watchDirs: ['web/public/assets'],
    watchFiles: ['web/public/assets/client.js', 'web/public/assets/styles.css'],
    pollIntervalMs: 250,
  })
)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `watchFiles` | `string[]` | `['web/public/assets/client.js', 'web/public/assets/styles.css']` | Files monitored for mtime changes. |
| `watchDirs` | `string[]` | `['web/public/assets']` | Directories watched for `.js` and `.css` updates. |
| `pollIntervalMs` | `number` | `250` | Interval in milliseconds for stat-based mtime polling on `watchFiles`. |

## Resolution Precedence

`dexDevReloadRouter` resolves its watch targets in this order:

1. Explicit options passed to `dexDevReloadRouter({ watchFiles, watchDirs, pollIntervalMs })`.
2. `watchFiles` / `devWatchFiles` and `watchDirs` / `devWatchDirs` in `dex.config.*`.
3. Built-in defaults (`web/public/assets`, `web/public/assets/client.js`, and `web/public/assets/styles.css`).

## See Also

- [Watch Process](../dev/watch-process): File watching and the development pipeline.
- [Dev Reload (`@dex/dev`)](../dev/dev-reload): Client `EventSource` snippet.
- [Dev vs Production](../core-concepts/dev-vs-prod): How development and production modes differ.
