---
title: "Watch Process"
description: "Understand the 4 concurrent development watchers in dexDev and the 6-stage dexBuild pipeline."
---

# Watch Process

Local development and production builds share the same routing and asset conventions, managed by `@dex/dev`. `dexDev` keeps your feedback loop responsive while you edit files, and `dexBuild` turns the same project into a self-contained `build/` directory when you are ready to ship.

## Development mode (`dexDev`)

When you run `bun run dev` or `dex start`, `dexDev({ rootDir, defineArgs? })` runs through three steps:

1. Resolves client-safe public environment variables (`PUBLIC_*`, `NEXT_PUBLIC_*`, `VITE_*`) from `.env` and `process.env` via `getPublicEnvDefines(rootDir)` if `defineArgs` is not provided.
2. Runs `bunx --bun dex-router generate` once so `routes.ts`, `manifest.json`, and `layouts.ts` exist before the server boots.
3. Launches **4 concurrent processes** through `spawnGroup`:

| Process name | Command | Purpose |
|---|---|---|
| `routes:watch` | `bunx --bun dex-router watch --pagesDir web/pages --layoutsDir web/layouts ...` | Watches `web/pages` and `web/layouts` and regenerates route and layout manifests. |
| `styles:watch` | `bun tailwindcss -i web/styles/index.css -o web/public/assets/styles.css --watch` | Recompiles Tailwind CSS when stylesheets or markup change. |
| `client:watch` | `bun build core/bootstrap/web.tsx --target browser --splitting --format esm --outdir web/public/assets --entry-naming client.[ext] ... --watch` | Bundles code-split ESM client code with public `.env` `--define` substitutions. |
| `server:dev` | `bun --watch core/runtime/app/index.ts` | Runs and restarts the dev server whenever server code changes. |

### Process supervision with `spawnGroup`

`spawnGroup(tasks)` prefixes stdout and stderr lines from each child process with a colorized label such as `[routes:watch]` or `[client:watch]` so you can read all four streams in one terminal. Set `DEX_DEV_RAW=1` to inherit raw stdio without prefixes, or `NO_COLOR=1` to turn off ANSI colors.

If any child exits with a non-zero status, or when `SIGINT` or `SIGTERM` arrives, `spawnGroup` shuts down all sibling processes cleanly so nothing is left orphaned in the background.

## Production build pipeline (`dexBuild`)

When you run `dex build` (or `bun run build`), `dexBuild({ rootDir, defineArgs? })` runs six stages in sequence using `dexPrepareBuild`, `dexPrerender`, and `dexBuildClient`:

1. **Stage 1: Route and layout generation**
   Runs `bunx --bun dex-router generate` to write `core/router/.generated/routes.ts`, `core/router/.generated/manifest.json`, and `core/router/.generated/layouts.ts`.
2. **Stage 2: Build directory preparation (`dexPrepareBuild`)**
   Removes any previous `build/` directory, creates `build/assets/`, and copies `web/public/index.html` to `build/index.html`.
3. **Stage 3: Static prerendering (`dexPrerender`)**
   Inspects `dex.config.ts` `renderStrategy` (default `'spa'`) and per-page `metadata.renderStrategy`. For each static route resolving to `'ssg'`:
   - Wraps `GlobalLayout > NamedLayout > Page` inside `<RouterContext.Provider value={createStaticRouterState(routePath, {})}>` and renders HTML via `react-dom/server` `renderToString`.
   - Inserts rendered markup into `<div id="root">...</div>`.
   - Inserts page `<head>` metadata (`title`, `description`, Open Graph, and Twitter card tags) and Google Fonts (`cfg.fonts`).
   - Writes each page to `build/__ssg/<route>/index.html` (or `build/__ssg/index.html` for `/`) and copies the prerendered tree to `build/<route>/index.html`.
4. **Stage 4: CSS compilation**
   Runs `bun tailwindcss -i web/styles/index.css -o build/assets/styles.css --minify`.
5. **Stage 5: ESM client bundling (`dexBuildClient`) and cache busting**
   Runs `bun build core/bootstrap/web.tsx --target browser --splitting --format esm --minify --outdir build/assets --entry-naming client.[ext] --chunk-naming chunks/[name]-[hash].[ext]` with `defineArgs`. It then computes 8-character SHA-256 content hashes for `build/assets/client.js` and `build/assets/styles.css`, and stamps `?v=<hash>` onto `/assets/client.js` and `/assets/styles.css` across every HTML file under `build/**/*.html` (ensuring `<script type="module">` on `client.js`).
6. **Stage 6: Standalone production server binary**
   Runs `bun build --compile core/runtime/server/prod.ts --outfile build/server` to produce a self-contained server executable.

## Manual route regeneration

If you ever need to regenerate routes and layouts outside of `dexDev` or `dexBuild`:

```bash
bunx --bun dex-router generate
```

## See also

- [Dev Reload](./dev-reload): How browser refresh works in development
- [Dev vs Production](../core-concepts/dev-vs-prod): Key differences between local and live modes
- [Build Process](../core-concepts/build-process): Closer look at the build output
