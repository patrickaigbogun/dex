---
title: "Development"
description: "How Dex coordinates local watchers, live browser reload, and production builds through @dex/dev."
---

# Development

When you are working on a Dex application, several things need to happen at once: route manifests update as you add pages, stylesheets recompile as you edit markup, browser bundles rebuild, and the server restarts when backend code changes. `@dex/dev` coordinates all of that behind a single command so you do not have to manage four separate terminal tabs.

## Reading order

1. [Watch Process](./watch-process): How `dex start` supervises your local watchers and how `dex build` prepares a release.
2. [Dev Reload](./dev-reload): How browser tabs refresh automatically when assets change in development.

## Everyday commands

```bash
# Start all 4 development watchers
bun run dev
# or
dex start

# Run the 6-stage production build
bun run build
# or
dex build
```

## Exported API (`@dex/dev`)

If you are building custom tooling around Dex, `@dex/dev` exports the underlying functions directly:

| Export | Purpose |
|---|---|
| `dexDev(opts)` | Generates initial routes, resolves public environment defines, and starts 4 concurrent watchers via `spawnGroup`. |
| `dexBuild(opts)` | Runs the 6-stage production build pipeline (routes, prepare, prerender, CSS, client with hash busting, compiled server). |
| `dexPrepareBuild(opts)` | Cleans and creates `build/`, `build/assets/`, and copies `web/public/index.html` to `build/index.html`. |
| `dexPrerender(opts)` | Prerenders static `ssg` routes with `<RouterContext.Provider>`, `<head>` metadata, and Google Fonts into `build/__ssg/`. |
| `dexBuildClient(opts)` | Runs `bun build core/bootstrap/web.tsx --splitting --format esm --minify` into `build/assets/`. |
| `spawnGroup(tasks)` | Runs concurrent child processes with color-coded log prefixes and coordinated shutdown on error or signal. |
