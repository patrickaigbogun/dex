---
title: "Production Build"
description: "Compile production assets, static HTML, PPR shells, and the standalone server binary with dex build."
---

# Production Build

When you are ready to prepare a release, run `dex build` (or `bun run build`) to compile everything your app needs into `build/`:

```bash
dex build
```

## What gets built

```text
build/
├── server                 # Standalone compiled server executable
├── index.html             # Auto-generated SPA shell with cache-busted asset URLs (?v=<hash>)
├── __ssg/                 # Pre-rendered SSG route HTML
├── __ppr/                 # Pre-rendered PPR shells and resume state
├── <route>/index.html     # Static route HTML copied at the build root
└── assets/
    ├── client.js          # Client entry bundle
    ├── chunks/            # Code-split ESM route chunks
    └── styles.css         # Minified Tailwind CSS bundle
```

## Running the build

You can start the production server straight from the CLI:

```bash
dex start -p
```

Or run the compiled `build/server` binary directly on a compatible Linux, macOS, or Windows host without needing a global runtime installed:

```bash
cd build
NODE_ENV=production PORT=7990 ./server
```

## Public vs server environment variables

Dex draws a clear line between values meant for the browser and secrets meant only for your server:

- Variables prefixed with `PUBLIC_`, `NEXT_PUBLIC_`, or `VITE_` are inlined into your client bundles when `dex build` runs.
- All other environment variables (such as `DATABASE_URL`, `BETTER_AUTH_SECRET`, `REDIS_URL`, and `S3_SECRET_ACCESS_KEY`) stay strictly on the server and are read from the environment at runtime.

## Next

Choose how you want to host your app in [Platforms](./platforms).
