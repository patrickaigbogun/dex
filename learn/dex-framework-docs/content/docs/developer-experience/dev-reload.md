---
title: "Dev Reload"
description: "Automatic browser refresh during development using Server-Sent Events at /__dev/reload."
---

# Dev Reload

When you save a component or edit a stylesheet, you should not have to switch windows and hit refresh. In development, Dex watches your built client and CSS outputs and notifies open browser tabs to reload as soon as the new files land on disk.

## How it works

When the in-process client watcher (`dexBuildClient` + `startDevClientWatcher`) or `styles:watch` writes updated bundles into `web/public/assets`, `dexDevReloadRouter()` from `@dex/server` picks up the file or directory change via native `fs.watch` and pushes a `reload` event over Server-Sent Events (SSE) at `/__dev/reload`.

## Configuration

You can pass explicit watch paths when mounting `dexDevReloadRouter`:

```ts
import { dexDevReloadRouter } from '@dex/server'

app.use(
  dexDevReloadRouter({
    watchDirs: ['web/public/assets'],
    watchFiles: ['web/public/assets/client.js', 'web/public/assets/styles.css'],
  })
)
```

## Configuration resolution

`dexDevReloadRouter` itself does not read project configuration files directly:

1. Explicit `watchFiles` and `watchDirs` passed to `dexDevReloadRouter({ watchFiles, watchDirs })` are watched directly via `fs.watch`.
2. If omitted, `dexDevReloadRouter` falls back to its built-in defaults (`web/public/assets`, `web/public/assets/client.js`, `web/public/assets/styles.css`).

When running `dex start`, `createDevServer` (`@dex/core/server-dev`) reads your configuration from `config/core/` (`server.watchFiles` / `watchFiles` and `server.watchDirs` / `watchDirs`) and passes the resolved paths into `dexDevReloadRouter({ watchFiles, watchDirs })`.

## Browser listener

Dex generates the HTML shell automatically (no `web/public/index.html` boilerplate required). In development mode, the generated shell opens an `EventSource` connection to `/__dev/reload` and reloads the page once when a `reload` event arrives:

```html
<script>
  (() => {
    try {
      const es = new EventSource('/__dev/reload')
      let reloading = false
      es.addEventListener('reload', () => {
        if (reloading) return
        reloading = true
        location.reload()
      })
      es.onerror = () => {
        try { es.close() } catch {}
      }
    } catch {}
  })()
</script>
```

In production (`NODE_ENV === 'production'`), `/__dev/reload` returns `404` immediately and starts no file watchers, so the browser closes the `EventSource` quietly without affecting live visitors.

## See also

- [Watch Process](./watch-process): File watching and the build pipeline
- [Server Package Reference](../packages/server): `dexDevReloadRouter` options and behavior
- [Production Build](../deployment/production-build): Compiling and running the production build
