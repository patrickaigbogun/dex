---
title: "Platforms"
description: "Deploy Dex apps to Vercel, Docker, Cloudflare, Netlify, Railway, and Render using config/deploy/ and dex deploy."
---

# Deployment Platforms

Dex supports six first-class deployment targets: **Vercel**, **Docker**, **Cloudflare**, **Netlify**, **Railway**, and **Render**.

## Declarative Deploy Configuration

Enable your target platforms in `config/deploy/index.ts`:

```ts
import { defineDeployConfig } from '@dex/core'

export default defineDeployConfig({
  docker: true,
  vercel: true,
})
```

Run `dex construct` to scaffold typed per-target override stubs in `config/deploy/<target>.ts` (or pass `--dry-run` to preview changes first).

## Generating and Running Deployments

Use `dex deploy <target>` to generate platform configuration files and build artifacts:

```bash
dex deploy <vercel|docker|cloudflare|netlify|railway|render> [--dry-run] [--prod]
```

### Vercel

`dex deploy vercel` prepares a **Vercel Build Output API v3** bundle (`.vercel/output/`) with immutable `/assets/*` caching headers, subdomain rewrites, and a serverless API function.

- If the `vercel` CLI is installed, `dex deploy vercel` runs `vercel deploy --prebuilt` automatically (add `--prod` for production).
- Pass `--dry-run` to generate `.vercel/output/` without invoking `vercel`.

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

`dex deploy netlify` and `dex deploy cloudflare` generate platform configuration for serving your static build output and routing rules, then print the exact provider CLI command (`netlify deploy --dir=build` or `wrangler deploy`) to publish.
