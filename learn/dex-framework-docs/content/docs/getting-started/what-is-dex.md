---
title: "What is Dex?"
description: "An overview of Dex's full-stack capabilities, architecture, and developer workflow."
---

# What is Dex?

Dex is a **Bun-first full-stack web framework** for building React 19 frontends and Elysia APIs in a single, clean TypeScript workspace. Instead of gluing together a bundler, router, server, API client, and infrastructure wrappers yourself, Dex gives you cohesive defaults that stay transparent and easy to customize.

## What You Get Out of the Box

- **File-Based React 19 Routing**: Drop `.tsx` files into `web/pages/` to create routes. Export a `loader()` for server-side data fetching, read it in components with `useLoaderData()`, and set page metadata with `<Head />` or `metadata`.
- **Flexible Rendering per Route**: Choose `spa`, `ssg`, `ssr`, `isr`, or `ppr` globally or on individual pages without switching frameworks.
- **Elysia API Backend**: Write typed HTTP routes under `routes/api/` with Standard Schema validation and declarative route caching.
- **Typed API Client**: Use `@dex/pie` or `dex pie generate` to get end-to-end autocomplete for your backend or any OpenAPI specification.
- **First-Class Full-Stack Adapters**: Opt into PostgreSQL, MySQL, or SQLite via Drizzle ORM, authentication via Better Auth, S3 or local storage, SMTP or HTTP email, Redis caching, and BullMQ background queues with `config/adapters/` and `dex construct`.
- **Production Security & Observability**: Built-in CSRF protection, Zstd and Gzip response compression, and structured logging to stdout and rotating `logs/dex.log` files.
- **Single-Binary Deployment**: Compile your app into a standalone production server in `build/` or prepare deployments for Vercel, Docker, Cloudflare, Netlify, Railway, or Render.

## Clean Project Layout

A Dex app separates user code from configuration cleanly:

```text
my-app/
├── config/
│   ├── core/          # Router, server, API, and build configuration
│   ├── adapters/      # Optional database, auth, storage, mail, cache, queue config
│   └── deploy/        # Optional deployment target overrides
├── web/
│   ├── pages/         # Route components and optional server loaders
│   ├── layouts/       # Global and named layouts
│   ├── public/        # Static index.html and public files
│   └── styles/        # Tailwind CSS entry point
├── routes/
│   └── api/           # Elysia API endpoints
├── lib/
│   └── api.ts         # Typed API client
└── logs/
    └── dex.log        # Rotating application and request logs
```

## Next

Ready to build something? Continue to [Your First App](./your-first-app).
