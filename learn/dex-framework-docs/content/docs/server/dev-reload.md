---
title: "Dev Reload"
description: "Automatically refresh the browser during development when built client scripts or stylesheets change."
---

# Dev Reload

`dexDevReloadRouter` exposes a Server-Sent Events (SSE) endpoint at `/__dev/reload` so the browser refreshes automatically whenever your client bundle or CSS changes during development.

## How It Works

1. The browser opens an `EventSource('/__dev/reload')` connection included in `web/public/index.html`.
2. `dexDevReloadRouter` monitors `watchDirs` for `.js` and `.css` changes and watches `watchFiles` directly using native file watching (`fs.watch`).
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
  })
)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `watchFiles` | `string[]` | `['web/public/assets/client.js', 'web/public/assets/styles.css']` | Files watched with `fs.watch` for changes. |
| `watchDirs` | `string[]` | `['web/public/assets']` | Directories watched with `fs.watch` for `.js` and `.css` updates. |

## Configuration Resolution

`dexDevReloadRouter` itself does not read project configuration files directly:

1. If you pass `watchFiles` or `watchDirs` to `dexDevReloadRouter({ watchFiles, watchDirs })`, those resolved paths are watched.
2. Otherwise, it falls back to the built-in defaults (`web/public/assets`, `web/public/assets/client.js`, and `web/public/assets/styles.css`).

When running `dex start`, `createDevServer` (`@dex/core/server-dev`) loads your project configuration from `config/core/` (`server.watchFiles` / `watchFiles` and `server.watchDirs` / `watchDirs`) and passes those resolved paths into `dexDevReloadRouter({ watchFiles, watchDirs })`.

## See Also

- [Watch Process](../dev/watch-process): File watching and the development pipeline.
- [Dev Reload (`@dex/dev`)](../dev/dev-reload): Client `EventSource` snippet.
- [Production Build](../deployment/production-build): Compiling and running the production build.
