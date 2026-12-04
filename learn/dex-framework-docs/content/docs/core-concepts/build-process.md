---
title: "Build Process"
description: "Understand what dex build generates for frontend bundles, static HTML, PPR shells, and the standalone server binary."
---

# Build Process

When you are ready to ship, run:

```bash
dex build
```

Dex runs an end-to-end production build and writes the result to `build/` (or your configured `build.outDir`).

## What `dex build` Does

1. **Generates route manifests** — Scans `web/pages/` and `web/layouts/` so every page and layout is indexed for both client routing and server rendering.
2. **Pre-renders SSG and PPR routes** — Renders `ssg` pages to static HTML with injected `<head>` metadata and Google Fonts, and generates static HTML shells and resume metadata for `ppr` routes.
3. **Compiles CSS and client bundles** — Builds minified Tailwind CSS and code-split ESM JavaScript bundles, automatically stripping server-only `loader()` code from client chunks.
4. **Inlines public environment variables** — Replaces `PUBLIC_*`, `NEXT_PUBLIC_*`, and `VITE_*` references at build time while keeping server-only secrets strictly on the server.
5. **Applies cache busting** — Appends content hashes (`?v=<hash>`) to `/assets/client.js` and `/assets/styles.css` across generated HTML files so browsers and CDNs can cache assets aggressively.
6. **Compiles the production server** — Bundles your server configuration, Elysia API routes under `routes/api/`, and server-side route rendering into a standalone `build/server` executable.

## Build Output Layout

```text
build/
├── server                 # Standalone compiled Bun server executable
├── index.html             # SPA shell with cache-busted asset URLs
├── __ssg/                 # Pre-rendered SSG route HTML
├── __ppr/                 # Pre-rendered PPR static shells and resume state
├── about/index.html       # Copied static route HTML for direct file serving
└── assets/
    ├── client.js          # Client entry bundle
    ├── chunks/            # Code-split lazy route chunks
    └── styles.css         # Minified stylesheet
```

## Running the Production Build

Start the compiled production server directly or via the CLI:

```bash
dex start -p
```

Or run the binary directly inside `build/`:

```bash
cd build
NODE_ENV=production ./server
```

## Next

Compare development and production behavior in [Dev vs Production](./dev-vs-prod).
