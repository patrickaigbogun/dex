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

### Vercel (Native Bun `bun1.x` Runtime)

`dex deploy vercel` prepares a Vercel Build Output API v3 bundle (`.vercel/output/`) configured for Vercel's native Bun runtime (`bun1.x`), with immutable `/assets/*` caching headers, subdomain rewrites, and serverless routing. It supports API routes, `ssr`, `isr`, `ppr`, and Bun-native adapters.

Because Vercel's serverless filesystem is ephemeral, `logs/dex.log` is not persisted across invocations. Dex outputs structured JSON logs to `stdout` and `stderr` for Vercel Runtime Logs and Observability. During `dex deploy vercel`, Dex prints a warning about ephemeral file logs and notes Vercel Blob or log drains if you need persistent log files.

- If the `vercel` CLI is installed, `dex deploy vercel` runs `vercel deploy --prebuilt` automatically (add `--prod` for production).
- Pass `--dry-run` to write `.vercel/output/` without invoking `vercel`.

### Full-Stack Container Targets (Docker, Railway, Render)

Docker, Railway, and Render run the compiled Dex server binary (`build/server`). These targets provide full support for API routes, `ssr`, `isr`, `ppr`, all adapters, and persistent `logs/dex.log` rotation.

#### Docker

`dex deploy docker` generates a multi-stage `Dockerfile`, `docker-compose.yml`, `.dockerignore`, and `.env.example` tailored for the standalone `build/server` binary:

```bash
dex deploy docker
docker compose up --build -d
```

Mount a persistent volume for `/app/logs` if you want rotated `logs/dex.log` files preserved across container recreations.

#### Railway and Render

`dex deploy railway` and `dex deploy render` prepare container and platform configuration files (`railway.toml`, `render.yaml`, `Dockerfile`, and `.dockerignore`) so you can deploy directly with `railway up` or a Render blueprint:

- Build command: `dex build` (or `bun run build`)
- Start command: `cd build && NODE_ENV=production ./server`

Attach persistent storage to the logs directory if your deployment requires log files to survive container restarts.

### Cloudflare Assets and Netlify (Static, SPA, and SSG Only)

`dex deploy cloudflare` and `dex deploy netlify` target static, SPA, and SSG deployments only. They do not run the Dex server binary, API routes, or server-rendered pages.

Before generating or publishing files, `dex deploy` inspects your project and applies two checks:

- **Blocks server-rendered pages**: If any page uses `ssr`, `isr`, or `ppr`, `dex deploy` halts with a list of the offending pages and advises you to switch those pages to `spa` or `ssg`, or to choose a full-stack target (`docker`, `railway`, `render`, or `vercel`).
- **Warns on server-only code**: Prints warnings if `routes/api/` exists or if browser frontend files reference Bun-specific APIs.

When all checks pass, `dex deploy cloudflare` writes `wrangler.toml` and `.assetsignore`, and `dex deploy netlify` writes `netlify.toml`, then prints the provider command (`wrangler deploy` or `netlify deploy --dir=build`) to publish. Pass `--dry-run` to generate configuration files without invoking the provider CLI.
