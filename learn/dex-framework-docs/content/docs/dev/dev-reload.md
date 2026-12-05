---
title: "Dev Reload"
description: "Automatic browser refresh during development using Server-Sent Events at /__dev/reload."
---

# Dev Reload

When you save a component or edit a stylesheet, you should not have to switch windows and hit refresh. In development, Dex watches your built client and CSS outputs and notifies open browser tabs to reload as soon as the new files land on disk.

## How it works

When `client:watch` or `styles:watch` writes updated bundles into `web/public/assets`, `dexDevReloadRouter()` from `@dex/server` picks up the file or directory change and pushes a `reload` event over Server-Sent Events (SSE) at `/__dev/reload`.

## Configuration

You can pass explicit watch paths and polling intervals when mounting `dexDevReloadRouter`:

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

## Configuration resolution

`dexDevReloadRouter` resolves its settings in this order:

1. Explicit options passed to `dexDevReloadRouter({ watchFiles, watchDirs, pollIntervalMs })`
2. Values from `dex.config.*` (`watchFiles` / `devWatchFiles`, `watchDirs` / `devWatchDirs`)
3. Built-in defaults (`web/public/assets`, `web/public/assets/client.js`, `web/public/assets/styles.css`)

## Browser listener

`web/public/index.html` opens an `EventSource` connection to `/__dev/reload` and reloads the page once when a `reload` event arrives:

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
- [Server Dev Reload](../server/dev-reload): Server plugin options and behavior
- [Dev vs Production](../core-concepts/dev-vs-prod): Environment differences
