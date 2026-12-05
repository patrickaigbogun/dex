---
title: "Platforms"
description: "Deploy Dex apps to Vercel, Docker, Cloudflare, Netlify, Railway, and Render using config/deploy/ and dex deploy."
---

# Deployment Platforms

When you prefer a managed host or containers over running `build/server` on a bare machine, Dex supports six deployment targets out of the box: **Vercel**, **Docker**, **Cloudflare**, **Netlify**, **Railway**, and **Render**.

## Declarative deploy configuration

Start by listing the platforms you target in `config/deploy/index.ts`:

```ts
import { defineDeployConfig } from '@dex/core'

export default defineDeployConfig({
  docker: true,
  vercel: true,
})
```

Run `dex construct` to scaffold typed per-target override files in `config/deploy/<target>.ts`. Pass `--dry-run` first if you want to preview which files Dex will create.

## Generating and running deployments

Use `dex deploy <target>` to generate the platform configuration and build output for a target:

```bash
dex deploy <vercel|docker|cloudflare|netlify|railway|render> [--dry-run] [--prod]
```

### Vercel

`dex deploy vercel` prepares a Vercel Build Output API v3 bundle (`.vercel/output/`) with immutable `/assets/*` caching headers, subdomain rewrites, and a serverless API function:

- If the `vercel` CLI is installed, `dex deploy vercel` runs `vercel deploy --prebuilt` automatically (add `--prod` for production).
- Pass `--dry-run` to write `.vercel/output/` without invoking `vercel`.

### Docker

`dex deploy docker` generates a multi-stage `Dockerfile`, `docker-compose.yml`, `.dockerignore`, and `.env.example` tailored for the standalone `build/server` binary:

```bash
dex deploy docker
docker compose up --build -d
```

### Railway and Render

`dex deploy railway` and `dex deploy render` prepare container and platform configuration files so you can deploy directly with `railway up` or a Render blueprint:

- Build command: `dex build` (or `bun run build`)
- Start command: `cd build && NODE_ENV=production ./server`

### Netlify and Cloudflare

`dex deploy netlify` and `dex deploy cloudflare` generate the configuration files needed to serve your static build output and routing rules, then print the exact provider command (`netlify deploy --dir=build` or `wrangler deploy`) to publish.
