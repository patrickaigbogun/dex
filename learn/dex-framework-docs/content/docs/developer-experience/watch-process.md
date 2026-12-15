---
title: "Watch Process"
description: "Understand how dexDev coordinates in-process and spawned watchers and how the 6-stage dexBuild pipeline works."
---

# Watch Process

Local development and production builds share the same routing and asset conventions, managed by `@dex/dev`. `dexDev` keeps your feedback loop responsive while you edit files, and `dexBuild` turns the same project into a self-contained `build/` directory when you are ready to ship.

## Development mode (`dexDev`)

When you run `bun run dev` or `dex start`, `dexDev({ rootDir, defineArgs?, noWatch? })` runs through three steps:

1. Resolves client-safe public environment variables (`PUBLIC_*`, `NEXT_PUBLIC_*`, `VITE_*`) from `.env` and `process.env` via `getPublicEnvDefines(rootDir)` if `defineArgs` is not provided.
2. Runs initial route and layout generation in-process (`generateFsRoutes` and `generateLayouts`) to write `.dex/generated/routes.ts`, `.dex/generated/manifest.json`, and `.dex/generated/layouts.ts`, runs any plugin `onGenerate` hooks, and ensures `.dex/generated/client-entry.tsx` exists (`ensureGeneratedClientEntry`).
3. Runs route and client watching in-process while spawning CSS and server watchers through `spawnGroup` (or runs a single build and `@dex/core/server-dev` when `noWatch` is enabled):

| Worker | How it runs | Purpose |
|---|---|---|
| `watchFsRoutes` | In-process (`@dex/router/generate`) | Watches `web/pages` and `web/layouts` and regenerates `.dex/generated/routes.ts`, `.dex/generated/manifest.json`, and `.dex/generated/layouts.ts`. |
| `dexBuildClient` + `startDevClientWatcher` | In-process (`Bun.build` + `fs.watch`) | Bundles `.dex/generated/client-entry.tsx` into `web/public/assets/` and rebuilds when `web/` or generated route files change. |
| `styles:watch` | Spawned (`bun tailwindcss -i web/styles/index.css -o web/public/assets/styles.css --watch`) | Recompiles Tailwind CSS when stylesheets or markup change. |
| `server:dev` | Spawned (`bun --watch` on `@dex/core/server-dev`) | Runs and restarts the dev server whenever server code changes. |

### Process supervision with `spawnGroup`

`spawnGroup(tasks)` prefixes stdout and stderr lines from each spawned child process with a colorized label such as `[styles:watch]` or `[server:dev]` so you can read the output streams in one terminal. Set `DEX_DEV_RAW=1` to inherit raw stdio without prefixes, or `NO_COLOR=1` to turn off ANSI colors.

If any child exits with a non-zero status, or when `SIGINT` or `SIGTERM` arrives, `spawnGroup` shuts down all sibling processes cleanly and aborts the in-process watchers so nothing is left orphaned in the background.

## Production build pipeline (`dexBuild`)

When you run `dex build` (or `bun run build`), `dexBuild({ rootDir, defineArgs? })` runs six stages in sequence using `dexPrepareBuild`, `dexPrerender`, `dexBuildClient`, and `dexBuildServer`:

1. **Stage 1: Route and layout generation**
   Runs `generateFsRoutes` and `generateLayouts` in-process to write `.dex/generated/routes.ts`, `.dex/generated/manifest.json`, and `.dex/generated/layouts.ts`, then runs any plugin `onGenerate` hooks.
2. **Stage 2: Build directory preparation (`dexPrepareBuild`)**
   Removes any previous `build/` directory, creates `build/assets/`, copies user static files from `web/public/`, and writes the auto-generated production HTML shell to `build/index.html` (without the dev reload script).
3. **Stage 3: Static and PPR prerendering (`dexPrerender`)**
   Inspects `config/core/` `renderStrategy` (default `'spa'`) and per-page `metadata.renderStrategy`. For each static route resolving to `'ssg'` or `'ppr'`:
   - Wraps `GlobalLayout > NamedLayout > Page` inside `<RouterContext.Provider value={createStaticRouterState(routePath, {})}>` and prerenders HTML via `react-dom/static` `prerender`.
   - Inserts rendered markup into `<div id="root">...</div>`, along with page `<head>` metadata (`title`, `description`, Open Graph, and Twitter card tags) and Google Fonts (`cfg.fonts`).
   - Writes `'ssg'` pages to `build/__ssg/<route>/index.html` (or `build/__ssg/index.html` for `/`) and copies the prerendered tree to `build/<route>/index.html`.
   - Writes `'ppr'` shells and postponed resume state to `build/__ppr/<route>/prelude.html` and `build/__ppr/<route>/postponed.json` (or `build/__ppr/` for `/`).
4. **Stage 4: CSS compilation**
   Runs `bun tailwindcss -i web/styles/index.css -o build/assets/styles.css --minify`.
5. **Stage 5: ESM client bundling (`dexBuildClient`) and cache busting**
   Runs `Bun.build` in-process on `.dex/generated/client-entry.tsx` (`target: 'browser'`, `splitting: true`, `format: 'esm'`, `minify: true`, `outdir: 'build/assets'`, `entry: 'client.js'`, `chunk: 'chunks/[name]-[hash].[ext]'`) with `defineArgs` and `createStripLoaderPlugin`. It then computes 8-character SHA-256 content hashes for `build/assets/client.js` and `build/assets/styles.css`, and stamps `?v=<hash>` onto `/assets/client.js` and `/assets/styles.css` across every HTML file under `build/**/*.html` (ensuring `<script type="module">` on `client.js`).
6. **Stage 6: Standalone production server binary (`dexBuildServer`)**
   Generates `.dex/generated/prod-server-entry.ts` and compiles it in-process with `Bun.build({ compile: { outfile: 'build/server' }, minify: true })` to produce a self-contained server executable.

## Manual route regeneration

If you need to regenerate routes and layouts outside of `dexDev` or `dexBuild`, call the `@dex/router/generate` helpers from a script:

```ts
import { generateFsRoutes, generateLayouts } from '@dex/router/generate'

await generateFsRoutes({
  pagesDir: 'web/pages',
  outTs: '.dex/generated/routes.ts',
  outJson: '.dex/generated/manifest.json',
})
await generateLayouts({
  layoutsDir: 'web/layouts',
  outTs: '.dex/generated/layouts.ts',
})
```

## See also

- [Dev Reload](./dev-reload): How browser refresh works in development
- [Server Package Reference](../packages/server): How `dexDevReloadRouter` watches built assets
- [Production Build](../deployment/production-build): Closer look at the build output
