---
title: "Production Build"
description: "Compile production assets, static HTML, PPR shells, and the standalone server binary with dex build."
---

# Production Build

Run `dex build` (or `bun run build`) to compile a production-ready build into `build/`.

```bash
dex build
```

## What Gets Built

```text
build/
├── server                 # Standalone compiled Bun server executable
├── index.html             # SPA shell with cache-busted asset URLs (?v=<hash>)
├── __ssg/                 # Pre-rendered SSG route HTML
├── __ppr/                 # Pre-rendered PPR shells and resume state
├── <route>/index.html     # Static route HTML copied at the build root
└── assets/
    ├── client.js          # Client entry bundle
    ├── chunks/          # Code-split ESM route chunks
    └── styles.css       # Minified Tailwind CSS bundle
```

## Running the Build

Start the production server with the CLI:

```bash
dex start -p
```

Or execute the compiled binary directly on any compatible Linux, macOS, or Windows host without installing Bun globally:

```bash
cd build
NODE_ENV=production PORT=7990 ./server
```

## Public vs Server Environment Variables

- Variables prefixed with `PUBLIC_`, `NEXT_PUBLIC_`, or `VITE_` are inlined into browser bundles during `dex build`.
- All other environment variables (such as `DATABASE_URL`, `BETTER_AUTH_SECRET`, `REDIS_URL`, and `S3_SECRET_ACCESS_KEY`) remain strictly server-side and are read at runtime.

## Next

Choose your hosting target in [Platforms](./platforms).
