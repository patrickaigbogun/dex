---
title: "The Developer Experience"
description: "How Dex coordinates local watchers, live browser reload, and production builds through @dex/dev."
---

# The Developer Experience

When you are working on a Dex application, several things need to happen at once: route manifests update as you add pages, stylesheets recompile as you edit markup, browser bundles rebuild, and the server restarts when backend code changes. `@dex/dev` coordinates all of that behind a single command so you do not have to manage four separate terminal tabs.

## Reading order

1. [Watch Process](./watch-process): How `dex start` supervises your local watchers and how `dex build` prepares a release.
2. [Dev Reload](./dev-reload): How browser tabs refresh automatically when assets change in development.

## Everyday commands

```bash
# Start the development watchers and dev server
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
| `dexDev(opts)` | Runs route/layout generation (`watchFsRoutes`) and client building/watching (`dexBuildClient` + `startDevClientWatcher` on `.dex/generated/client-entry.tsx`) in-process, and spawns `styles:watch` and `server:dev` (`@dex/core/server-dev`) via `spawnGroup`. |
| `dexBuild(opts)` | Runs the 6-stage production build pipeline: in-process route/layout generation to `.dex/generated/*`, directory prep, `ssg` (`build/__ssg/`) and `ppr` (`build/__ppr/`) prerendering, CSS, in-process client bundling on `.dex/generated/client-entry.tsx` with hash busting, and standalone server compilation on `.dex/generated/prod-server-entry.ts`. |
| `dexPrepareBuild(opts)` | Cleans and creates `build/`, `build/assets/`, copies static assets from `web/public/`, and writes the auto-generated `build/index.html` shell. |
| `dexPrerender(opts)` | Prerenders static `ssg` routes into `build/__ssg/` and `ppr` shells into `build/__ppr/` with `<RouterContext.Provider>`, `<head>` metadata, and Google Fonts. |
| `dexBuildClient(opts)` | Bundles `.dex/generated/client-entry.tsx` in-process via `Bun.build` (`splitting: true`, `format: 'esm'`, `minify: true`) into `build/assets/`. |
| `dexBuildServer(opts)` | Compiles `.dex/generated/prod-server-entry.ts` in-process via `Bun.build({ compile })` into the standalone `build/server` binary. |
| `spawnGroup(tasks)` | Runs concurrent child processes with color-coded log prefixes and coordinated shutdown on error or signal. |
