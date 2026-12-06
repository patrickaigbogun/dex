---
title: "Deployment"
description: "Build and deploy Dex applications as standalone server binaries or via platform adapters."
---

# Deployment

Shipping a Dex app can be as simple as copying a single executable to a server, or as automated as generating configuration for a managed host. Dex supports both approaches through `dex build` and `dex deploy` with `config/deploy/`.

## Choosing a target

Different hosting providers support different parts of a Dex application:

| Target | Runtime | APIs, SSR, ISR, PPR & Adapters | Logging behavior |
| --- | --- | --- | --- |
| **Docker, Railway, Render** | Compiled `build/server` binary | Full support (all rendering modes, APIs, and adapters) | Writes to `stdout`/`stderr` and rotates `logs/dex.log` when `server.logging` is enabled |
| **Vercel** | Native Bun `bun1.x` serverless runtime | Full support (APIs, SSR/ISR/PPR, and Bun-native adapters) | Structured JSON to `stdout`/`stderr`; `logs/dex.log` is ephemeral |
| **Cloudflare Assets & Netlify** | Static file hosting | Static, SPA, and SSG pages only | No Dex server process |

- **Full-stack container targets (`docker`, `railway`, `render`)** run the compiled server binary with persistent filesystem support for `logs/dex.log` rotation.
- **Vercel (`vercel`)** runs Dex on Vercel's native Bun runtime (`bun1.x`). Because serverless filesystems are ephemeral, `logs/dex.log` is not persisted across invocations; use Vercel Runtime Logs, Observability, Vercel Blob, or log drains for retention.
- **Cloudflare Assets (`cloudflare`) and Netlify (`netlify`)** host static, SPA, and SSG builds only. `dex deploy` blocks deployment if your app uses `ssr`, `isr`, or `ppr`, and warns if `routes/api/` exists or browser frontend files reference Bun-specific APIs.

## Reading order

1. [Production Build](./production-build): What `dex build` writes into `build/` and how to run `build/server`.
2. [Platforms](./platforms): How to prepare and deploy targets for Vercel, Docker, Cloudflare, Netlify, Railway, and Render.

## Quick start

```bash
# 1. Build production assets and the standalone server binary
dex build

# 2. Or prepare a managed platform deployment target
dex deploy docker
```
