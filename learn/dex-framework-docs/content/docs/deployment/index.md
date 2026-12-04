---
title: "Deployment"
description: "Build and deploy Dex applications as standalone server binaries or via platform adapters."
---

# Deployment

Dex supports both self-hosted single-binary deployments and managed platforms through `config/deploy/` and `dex deploy`.

## Reading Order

1. [Production Build](./production-build) — What `dex build` produces and how to run `build/server`.
2. [Platforms](./platforms) — Configure and deploy to Vercel, Docker, Cloudflare, Netlify, Railway, and Render.

## Quick Start

```bash
# 1. Build production assets and standalone server binary
dex build

# 2. Or prepare a platform deployment target
dex deploy docker
```
