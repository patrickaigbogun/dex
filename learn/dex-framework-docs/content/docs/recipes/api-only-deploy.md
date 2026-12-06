---
title: "Api Only Deploy"
description: "Run your built Dex application as an API-only backend without serving frontend HTML or assets."
---

# API-Only Deployment

Sometimes you want your Dex backend to run on its own. You might host your frontend separately on a static CDN, run an API gateway, or split a service out into its own backend deployment.

Dex supports this through a single runtime flag: `DEX_API_ONLY=1`.

## Build Your Application

Start by building your project as usual:

```bash
dex build
```

This compiles your server and API routes into `build/server`.

## Start in API-Only Mode

Set `DEX_API_ONLY=1` when launching the production server:

```bash
DEX_API_ONLY=1 dex start -p
```

If you are running the compiled binary directly inside `build/`:

```bash
cd build
DEX_API_ONLY=1 NODE_ENV=production ./server
```

## What Changes in API-Only Mode

When `DEX_API_ONLY` is set to `1` or `true`:

- Routes under `/api/*` continue to work normally.
- Static assets under `build/assets/` are not served.
- The SPA HTML fallback is disabled, so browser page paths are not served as HTML.
- The server keeps a smaller memory footprint because it skips frontend asset and HTML handling.

## Example: Deploying to Railway

Set `DEX_API_ONLY=1` in your hosting environment before starting the service:

```bash
railway variables set DEX_API_ONLY=1
railway up
```

## See Also

- [Production Build](../deployment/production-build): What `dex build` creates and how to run it.
- [Environment Config](../config/environment): Managing server-only and public environment variables.
- [Security](../security/): CSRF protection and security defaults.
- [Server Package Reference](../packages/server): Compression, fonts, and server helpers.
- [Recipes Index](./index): Browse the rest of the recipes.
