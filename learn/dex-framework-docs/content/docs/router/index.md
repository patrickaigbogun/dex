---
title: "Router"
description: "File-based React 19 routing, dynamic segments, layouts, server loaders, head metadata, and client navigation."
---

# Router

Dex turns your `web/pages/` and `web/layouts/` directories into a type-safe, code-split React 19 application with smooth client navigation, automatic prefetching, server `loader()` functions, and subdomain support.

## Reading Order

1. [Routing Rules](./routing-rules) — Route precedence, file conventions, and ignore rules.
2. [Dynamic Routes](./dynamic-routes) — Capture `[param]` and `[...catchAll]` URL segments.
3. [Layouts](./layouts) — Share UI across pages with global and named layouts, `<Outlet />`, and head metadata.
4. [Client Navigation](./client-navigation) — Navigate with `<Link />`, `<Redirect />`, hooks, `useLoaderData()`, and `<Head />`.
5. [Router API Reference](./reference) — Complete list of router components, hooks, and types.

## Quick Example

```text
web/
├── layouts/
│   ├── global.tsx         # Wraps every page
│   └── dashboard.tsx      # Named layout for dashboard routes
└── pages/
    ├── index.tsx          # /
    ├── about.tsx          # /about
    ├── _components/       # Ignored by router (_ prefix)
    └── users/[id].tsx     # /users/:id
```
