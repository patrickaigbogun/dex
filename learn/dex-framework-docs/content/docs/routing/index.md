---
title: "Router"
description: "File-based routing, dynamic segments, layouts, server loaders, head metadata, and client navigation."
---

# Router

Dex turns your `web/pages/` and `web/layouts/` directories into a typed, code-split application. As your app grows, the router handles client navigation, automatic prefetching, server `loader()` functions, `<Head />` metadata, and subdomain routing without extra wiring.

## Reading Order

1. [Routing Rules](./routing-rules): Route precedence, file conventions, and ignore rules.
2. [Dynamic Routes](./dynamic-routes): Capturing `[param]` and `[...catchAll]` URL segments.
3. [Layouts](./layouts): Sharing UI across pages with global and named layouts, `<Outlet />`, and head metadata.
4. [Client Navigation](./client-navigation): Moving between pages with `<Link />`, `<Redirect />`, hooks, `useLoaderData()`, and `<Head />`.
5. [Router Package Reference](../packages/router): Every router component, hook, helper, and type.

## Quick Example

A typical frontend layout stays small and readable from a single glance:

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
