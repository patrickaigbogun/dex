---
title: "Adapters"
description: "Reference overview of all runtime adapter and deploy adapter packages in Dex."
---

# Adapter Packages

Dex splits optional backend integrations and deployment targets into dedicated packages under `@dex/adapter-*` and `@dex/deploy-*`. Each package is configured declaratively via `config/adapters/` or `config/deploy/` and scaffolded with `dex construct` or `dex deploy`.

For usage guides and configuration examples, see [Adapters](../adapters/) and [Deployment](../deployment/).

## Runtime Adapter Packages

Runtime adapters resolve environment variables lazily at runtime and accept custom `provider` implementations for testing or alternative backends.

| Package | Responsibility | Guide |
|---|---|---|
| `@dex/adapter-db` | SQLite, PostgreSQL, and MySQL connection management (`bun:sqlite` / `Bun.sql`) and Drizzle ORM integration | [Database](../adapters/database) |
| `@dex/adapter-auth` | Better Auth session handling, request handler mounting, and Elysia auth plugin helpers | [Authentication](../adapters/auth) |
| `@dex/adapter-storage` | S3-compatible object storage, local filesystem storage, and browser storage (`createStorageAdapter`) | [Storage](../adapters/storage) |
| `@dex/adapter-mail` | SMTP and HTTP email transports (`createSmtpTransport`, `createHttpMailTransport`) with optional queue dispatch | [Mail](../adapters/mail) |
| `@dex/adapter-cache` | Key-value caching with Redis (`createRedisCache`) and read-through `remember()` deduplication | [Cache and Queues](../adapters/cache-and-queues) |
| `@dex/adapter-queue` | Background job queues and worker processors backed by BullMQ (`createQueue`, `Queueable`) | [Cache and Queues](../adapters/cache-and-queues) |

## Deploy Adapter Packages

Deploy adapters generate target-specific configuration files and build artifacts through a uniform `DexDeployAdapter` interface (`{ name, prepare(opts) }`).

| Package | Target | Default Export / Factory | Generated Output |
|---|---|---|---|
| `@dex/deploy-docker` | Docker | `dockerAdapter` / `createDockerAdapter()` | `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `.env.example` |
| `@dex/deploy-vercel` | Vercel | `vercelAdapter` / `createVercelAdapter(defaults?)` | `.vercel/output/` Build Output API v3 bundle (`dexBuildVercel`) |
| `@dex/deploy-cloudflare` | Cloudflare | `cloudflareAdapter` / `createCloudflareAdapter()` | `wrangler.toml`, `build/.assetsignore`, `.env.example` |
| `@dex/deploy-netlify` | Netlify | `netlifyAdapter` / `createNetlifyAdapter()` | `netlify.toml`, `.env.example` |
| `@dex/deploy-railway` | Railway | `railwayAdapter` / `createRailwayAdapter()` | `railway.toml`, `Dockerfile`, `.dockerignore`, `.env.example` |
| `@dex/deploy-render` | Render | `renderAdapter` / `createRenderAdapter()` | `render.yaml`, `Dockerfile`, `.dockerignore`, `.env.example` |

## See Also

- [Adapters Guide](../adapters/): Setting up runtime adapters with `config/adapters/index.ts` and `dex construct`
- [Deployment Guide](../deployment/): Production builds and platform deployment with `dex deploy`
