---
title: "Dex Documentation"
description: "Build full-stack React and Bun applications with file-based routing, typed APIs, adapters, and single-binary deployment."
---

# Dex Documentation

Welcome to the official documentation for **Dex**, a Bun-first full-stack React framework built for clarity and speed. Create pages with React 19, write backend endpoints with Elysia, connect databases and auth through modular adapters, and ship everything as a standalone production server.

## Follow the Linear Path

If you are new to Dex, read the sections in order:

1. **[Getting Started](./getting-started/)** — Install the `dex` CLI, scaffold a project, and understand the Dex workflow.
2. **[Core Concepts](./core-concepts/)** — Learn file-based routing, layouts, rendering strategies, configuration, and builds.
3. **[Router](./router/)** — Master dynamic routes, nested layouts, `<Head />`, `loader()` functions, and client navigation.
4. **[Server](./server/)** — Configure security, compression, request logging, and production server behavior.
5. **[Adapters](./adapters/)** — Wire up Drizzle ORM, Better Auth, object and local storage, email, Redis cache, and BullMQ queues.
6. **[CLI](./cli/)** — Scaffold apps, construct adapters, manage database schemas, and switch CLI versions.
7. **[Deployment](./deployment/)** — Compile your production build and deploy to Vercel, Docker, Cloudflare, Netlify, Railway, or Render.

## Jump by Topic

- **Typed API Client**: [Pie](./pie/) — Generate a type-safe HTTP client from any OpenAPI 3.x spec or Elysia API.
- **Development Workflow**: [Development](./dev/) — How live reload, browser console forwarding, and watchers work.
- **Common Patterns**: [Recipes](./recipes/) — Monorepos, custom folder layouts, API-only mode, static sites, and environment variables.
- **Quick Lookups**: [Reference](./reference/) and [Troubleshooting](./troubleshooting/).

## Read Docs in Your Terminal

Use `dex saviour` from your terminal to browse version-matched documentation offline and jump straight to pages on `https://framework.dexx.systems/docs`.
