---
title: "Dev Reference"
description: "Exports and task options provided by @dex/dev for local development and production builds."
---

# Dev API Reference

`@dex/dev` coordinates Dex's development watchers, client bundler, static pre-renderer, and production build pipeline. When you run `dex start` or `dex build`, these functions carry out the work.

## Exports from `@dex/dev`

```ts
import {
  spawnGroup,
  dexDev,
  dexBuild,
  dexBuildClient,
  dexBuildServer,
  dexPrepareBuild,
  dexPrerender,
  dexPrepareProvider,
  dexBuildVercel,
  resolveProjectPaths,
  ensureGeneratedClientEntry,
  createStripLoaderPlugin,
  type DexTaskOptions,
  type DexPrerenderOptions,
  type ResolvedProjectPaths,
  type DeployProvider,
  type VercelBuildOptions,
  type VercelConfigRoute,
  type VercelBuildOutputConfig,
  type Spawned,
} from '@dex/dev'
```

## Task Functions

### `dexDev(opts: DexTaskOptions)`

Generates initial routes, prepares client environment defines, and launches the development watchers and server supervisor through `spawnGroup`. Passing `noWatch: true` starts the server without file watchers.

### `dexBuild(opts: DexTaskOptions)`

Runs the full six-stage production build pipeline: route generation, build directory preparation, static and PPR pre-rendering, CSS compilation, client bundling with hash busting, and standalone server compilation.

### `dexPrepareBuild(opts: DexTaskOptions)`

Cleans and creates `build/` and `build/assets/`, and copies `web/public/index.html` into `build/index.html`.

### `dexPrerender(opts: DexPrerenderOptions)`

Pre-renders static (`ssg`) and `ppr` pages with router context, `<head>` metadata, and configured Google Fonts into `build/__ssg/`.

### `dexBuildClient(opts: DexTaskOptions)`

Bundles the client entry with code splitting, minification, and public environment defines (`getPublicEnvDefines`) into `build/assets/`.

### `dexBuildServer(opts: DexTaskOptions)`

Compiles the production server entrypoint and API routes into the standalone `build/server` executable.

### `dexPrepareProvider({ rootDir, provider })`

Prepares deployment artifacts and scaffolds missing provider configuration files (`vercel`, `netlify`, `cloudflare`, `railway`, `render`, or `docker`) along with `.env.example`, returning `{ filesWritten }`.

### `dexBuildVercel(opts: VercelBuildOptions)`

Builds the application into Vercel Build Output API v3 format under `.vercel/output/` (or `opts.outDir`), emitting static assets, route rewrites, and the serverless API function, and returning `{ outputDir, config }`.

### `spawnGroup(tasks)`

Spawns a group of child tasks concurrently, prefixes stdout and stderr lines with `[name]`, and shuts down the group cleanly if any task exits with an error or receives a termination signal. Set `DEX_DEV_RAW=1` to disable line prefixing when inspecting raw subprocess output.

### `resolveProjectPaths(rootDir: string)`

Returns `{ isLegacy, clientEntry, outRoutesTs, outRoutesJson, outLayoutsTs, serverDevEntry, serverProdEntry }` without reading config. Preserves legacy `core/` paths when `core/bootstrap/web.tsx` exists; otherwise resolves standard `.dex/generated/` and `@dex/core` entrypoints.

### `ensureGeneratedClientEntry(rootDir: string, paths?)`

Generates the client bootstrap entry (`paths.clientEntry`) that wires `<FileRouter />` with your generated routes, layouts, global layout (`web/layouts/global.tsx`), and reserved fallback views (`web/loading.tsx`, `web/error.tsx`, `web/not-found.tsx`).

### `createStripLoaderPlugin(pagesDirAbs: string)`

Creates a build plugin that strips server-only `loader` exports and their server-only imports from client browser bundles.

## Types

### `DexTaskOptions`

```ts
export type DexTaskOptions = {
  rootDir: string
  defineArgs?: string[]
  define?: Record<string, string>
  plugins?: BunPlugin[]
  noWatch?: boolean
  outdir?: string
  minify?: boolean
}
```

### `DexPrerenderOptions`

```ts
export type DexPrerenderOptions = DexTaskOptions
```

### `ResolvedProjectPaths`

```ts
export type ResolvedProjectPaths = {
  isLegacy: boolean
  clientEntry: string
  outRoutesTs: string
  outRoutesJson: string
  outLayoutsTs: string
  serverDevEntry: string
  serverProdEntry: string
}
```

### `Spawned`

```ts
export type Spawned = {
  name: string
  proc: ReturnType<typeof Bun.spawn>
}
```

## See Also

- [The Developer Experience](../developer-experience/): Overview of local development workflows
- [Watch Process](../developer-experience/watch-process): How watchers and the six-stage build pipeline run
