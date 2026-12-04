# Rendering & Build Pipeline (`@dex/dev`)

Dex supports per-app and per-page `renderStrategy` values: `'spa' | 'ssg' | 'ssr' | 'isr' | 'ppr'`.

## Strategies

| Strategy | Behavior |
|---|---|
| `spa` | Client-side React rendering from `index.html` shell |
| `ssg` | Static HTML prerendered at `dex build` into `build/__ssg/` & `build/<route>/index.html` |
| `ssr` | Server-rendered on every request with `loader` execution & Suspense streaming |
| `isr` | Cached HTML revalidated in background after `metadata.revalidate` seconds |
| `ppr` | Static shell paired with streamed dynamic Suspense boundaries |

Set default globally in `config/core/build.ts` (`renderStrategy`) or per page via `export const metadata = { renderStrategy: 'ssg', revalidate: 60 }`.

## Dev Mode (`dex start`)

- Generates `.dex/generated/routes.ts`, `manifest.json`, and `layouts.ts`.
- Runs in-process route watcher, Tailwind CSS watcher, debounced `Bun.build` ESM client bundler, and `bun --watch` server on port `7990`.
- Streams reload events via `/__dev/reload` SSE and forwards browser logs to terminal.

## Production Build (`dex build`)

1. Generates routes & layouts; prepares `build/`.
2. Prerenders `'ssg'` routes with `<RouterContext.Provider>`, `<head>` metadata, and Google Fonts.
3. Compiles minified Tailwind CSS and ESM code-split bundles (`build/assets/client.js`, `chunks/[name]-[hash].js`).
4. Rewrites `/assets/*?v=<hash>` cache-busting URLs across HTML files.
5. Compiles standalone executable `build/server` via `bun build --compile`.
