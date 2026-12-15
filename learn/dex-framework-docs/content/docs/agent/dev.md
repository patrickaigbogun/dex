---
title: "Dev"
description: "Agent reference for @dex/dev development watchers, build pipeline stages, and process supervision."
---

# `@dex/dev` (Agent Reference)

`@dex/dev` runs Dex's multi-process development workflow and the six-stage production build pipeline.

## Key Locations

- Task pipeline and watchers: `framework/packages/dev/src/tasks.ts`
- Process group supervisor: `framework/packages/dev/src/index.ts`
- Deploy artifact generators: `framework/packages/dev/src/deploy/`

## Core Exports

- `dexDev({ rootDir, defineArgs, define, plugins, noWatch, outdir, minify })`: Accepts `DexTaskOptions`, generates initial routes, injects public environment defines, and starts the development watchers and server via `spawnGroup`.
- `dexBuild({ rootDir, defineArgs, ... })`: Accepts `DexTaskOptions` and executes route generation, build preparation, static and PPR pre-rendering, CSS compilation, client bundling with hash busting, and server binary compilation.
- `dexPrepareBuild({ rootDir })`: Prepares `build/`, `build/assets/`, copies static assets from `web/public/`, and writes the auto-generated `build/index.html` shell.
- `dexBuildClient({ rootDir, defineArgs, define, plugins, outdir, minify })`: Bundles the client entry into `build/assets/` (or `outdir`) with code splitting and minification.
- `dexBuildServer({ rootDir })`: Compiles the production server into `build/server`.
- `dexPrerender({ rootDir })`: Accepts `DexPrerenderOptions` (same fields as `DexTaskOptions`, with no `outDir` option; reads `build.outDir` from config) and pre-renders `ssg` and `ppr` pages into `build/__ssg/` and `build/__ppr/`.
- `dexPrepareProvider({ rootDir, provider })` and `dexBuildVercel({ rootDir, defineArgs, outDir })`: Scaffold deployment provider configs and build `.vercel/output/` artifacts.
- `spawnGroup(tasks)`: Launches subprocesses with `[name]` output prefixes and coordinated shutdown on exit or signal.

## Notes for Agents

- Set `DEX_DEV_RAW=1` when you need raw subprocess output without `[name]` tags.
- `createStripLoaderPlugin` automatically removes server-only `loader` exports from browser bundles during builds; keep server-only secrets inside `loader()` or `routes/api/` and pass serializable JSON to components.

## See Also

- [The Developer Experience](../developer-experience/): Dev watchers and live reload
- [Dev Package Reference](../packages/dev): Complete API signatures and option types
- [Server Package Reference](../packages/server): Serving assets and rendered routes
