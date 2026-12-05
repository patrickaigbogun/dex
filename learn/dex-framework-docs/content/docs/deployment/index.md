---
title: "Deployment"
description: "Build and deploy Dex applications as standalone server binaries or via platform adapters."
---

# Deployment

Shipping a Dex app can be as simple as copying a single executable to a server, or as automated as generating configuration for a managed host. Dex supports both approaches through `dex build` and `dex deploy` with `config/deploy/`.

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
