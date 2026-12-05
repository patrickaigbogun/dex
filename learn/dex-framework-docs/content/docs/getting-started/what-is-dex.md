---
title: "What is Dex?"
description: "An overview of what Dex gives you, how a project is structured, and the workflow it encourages."
---

# What is Dex?

Dex is a full-stack web framework built for agents and their human companions. It taps into Bun, React, and Elysia so existing libraries work naturally, while giving you a calm, unified way to build software without gluing together a router, server, bundler, API client, and infrastructure setup by hand.

Day to day, you work in Dex's own terms: pages, layouts, loaders, API routes, adapters, logs, and builds. The framework stays transparent inside your repository so both you and your agents can read it, reason about it, and adapt it when a project calls for something custom.

## What You Get Out of the Box

- **File-Based Routing**: Drop `.tsx` files into `web/pages/` to create routes. Export a `loader()` to fetch data on the server, read it in your page with `useLoaderData()`, and set document tags with `<Head />` or `metadata`.
- **Flexible Rendering per Route**: Choose `spa`, `ssg`, `ssr`, `isr`, or `ppr` as your project default or on individual pages without changing how you write components.
- **Typed API Routes**: Organize HTTP endpoints under `routes/api/` with schema validation and route caching built into the same workspace as your UI.
- **Typed API Client**: Generate a typed route-tree client under `lib/api.ts` using `dex pie generate` so your frontend and backend stay in sync, or connect to any OpenAPI specification.
- **Opt-In Infrastructure Adapters**: Enable database, authentication, file storage, email, caching, and background queues through `config/adapters/` and wire them in with `dex construct`.
- **Sensible Defaults and Logs**: Built-in CSRF protection, response compression, and structured logs written both to your terminal and to rotating files in `logs/dex.log`.
- **Standalone Builds and Deployments**: Compile your application into a self-contained production server in `build/` or prepare deployment files for Vercel, Docker, Cloudflare, Netlify, Railway, or Render.

## A Predictable Project Layout

Every Dex project follows the same folder conventions so you always know where code and configuration belong:

```text
my-app/
├── config/
│   ├── core/          # Router, server, API, and build settings
│   ├── adapters/      # Optional database, auth, storage, mail, cache, and queue config
│   └── deploy/        # Optional deployment target overrides
├── web/
│   ├── pages/         # Route components and optional server loaders
│   ├── layouts/       # Global and named layouts
│   ├── public/        # Static index.html and public assets
│   └── styles/        # Stylesheet entry point
├── routes/
│   └── api/           # Backend API endpoints
├── lib/
│   └── api.ts         # Typed API client
└── logs/
    └── dex.log        # Rotating application and request logs
```

## Next

Ready to build something? Continue to [Your First App](./your-first-app) to walk through creating pages, layouts, loaders, and an API endpoint.
