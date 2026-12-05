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

- `dexDev({ rootDir, defineArgs, noWatch })`: Generates initial routes, injects public environment defines, and starts the development watchers and server via `spawnGroup`.
- `dexBuild({ rootDir, defineArgs })`: Executes route generation, build preparation, static and PPR pre-rendering, CSS compilation, client bundling with hash busting, and server binary compilation.
- `dexPrepareBuild({ rootDir })`: Prepares `build/`, `build/assets/`, and `build/index.html`.
- `dexBuildClient({ rootDir, defineArgs })`: Bundles the client entry into `build/assets/` with code splitting and minification.
- `dexBuildServer({ rootDir })`: Compiles the production server into `build/server`.
- `dexPrerender({ rootDir, outDir })`: Pre-renders `ssg` and `ppr` pages into `build/__ssg/`.
- `spawnGroup(tasks)`: Launches subprocesses with `[name]` output prefixes and coordinated shutdown on exit or signal.

## Notes for Agents

- Set `DEX_DEV_RAW=1` when you need raw subprocess output without `[name]` tags.
- `createStripLoaderPlugin` automatically removes server-only `loader` exports from browser bundles during builds; keep server-only secrets inside `loader()` or `routes/api/` and pass serializable JSON to components.

## See Also

- [Development Guide](../dev/): Dev watchers and live reload
- [Dev Reference](../reference/dev-reference): Complete API signatures and option types
- [Server Guide](../server/): Serving assets and rendered routes
