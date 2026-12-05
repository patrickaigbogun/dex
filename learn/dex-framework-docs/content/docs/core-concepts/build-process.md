---
title: "Build Process"
description: "Understand what dex build generates for client bundles, static HTML, PPR shells, and the standalone server."
---

# Build Process

When your application is ready to run in production, create a build from the terminal:

```bash
dex build
```

Dex runs a complete build pipeline and writes the output to `build/`, or to whichever `outDir` you configured in `config/core/build.ts`.

## What `dex build` Does

1. **Generates route manifests**: Scans `web/pages/` and `web/layouts/` so every page and layout is indexed for both client navigation and server rendering.
2. **Pre-renders `ssg` and `ppr` routes**: Renders `ssg` pages to static HTML with injected `<head>` tags and configured fonts, and prepares static shells and resume state for `ppr` routes.
3. **Prepares styles and browser bundles**: Compiles minified stylesheets and code-split client scripts while automatically stripping server-only `loader()` code out of browser bundles.
4. **Inlines public environment variables**: Replaces `PUBLIC_*`, `NEXT_PUBLIC_*`, and `VITE_*` references at build time while keeping server secrets strictly on the server.
5. **Applies cache busting**: Appends content hashes (`?v=<hash>`) to `/assets/client.js` and `/assets/styles.css` in generated HTML files so browsers and CDNs can cache assets safely.
6. **Compiles the production server**: Packages your server settings, API routes under `routes/api/`, and server rendering logic into a standalone `build/server` executable.

## Build Output Layout

After `dex build` finishes, the `build/` directory contains everything needed to serve your application:

```text
build/
├── server                 # Standalone compiled production server
├── index.html             # App shell with cache-busted asset URLs
├── __ssg/                 # Pre-rendered SSG route HTML
├── __ppr/                 # Pre-rendered PPR static shells and resume state
├── about/index.html       # Static route HTML for direct file serving
└── assets/
    ├── client.js          # Client entry bundle
    ├── chunks/            # Code-split lazy route chunks
    └── styles.css         # Minified stylesheet
```

## Running the Production Build

Start the compiled server through the CLI:

```bash
dex start -p
```

You can also run the compiled binary directly inside `build/`:

```bash
cd build
NODE_ENV=production ./server
```

## Next

Compare local development and production behavior in [Dev vs Production](./dev-vs-prod).
