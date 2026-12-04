---
title: "File-Based Routing"
description: "How files and folders inside web/pages/ map automatically to application routes."
---

# File-Based Routing

Dex maps files in `web/pages/` directly to URL routes. Create a `.tsx` file and it becomes reachable immediately in both development and production.

## Basic Routes

| File Path | URL Route |
|---|---|
| `web/pages/index.tsx` | `/` |
| `web/pages/about.tsx` | `/about` |
| `web/pages/pricing.tsx` | `/pricing` |

## Nested Routes

Folders create nested URL segments, and `index.tsx` serves as the folder's root route:

| File Path | URL Route |
|---|---|
| `web/pages/blog/index.tsx` | `/blog` |
| `web/pages/blog/archive.tsx` | `/blog/archive` |
| `web/pages/settings/profile.tsx` | `/settings/profile` |

## Dynamic and Catch-All Routes

Use square brackets for dynamic segments and `[...param]` for catch-all routes:

| File Path | URL Pattern | Example URL |
|---|---|---|
| `web/pages/users/[id].tsx` | `/users/:id` | `/users/42` |
| `web/pages/docs/[...slug].tsx` | `/docs/*` | `/docs/router/layouts` |

Read captured parameters inside your component with `useParams()` or inside a server `loader()` via `ctx.params`.

## Co-locating Helpers and Components

Any file or folder whose name starts with an underscore `_` is excluded from routing. Use this convention to keep page-specific components, hooks, or utilities next to the routes that use them:

```text
web/pages/
├── index.tsx
├── _components/
│   └── Hero.tsx       # Ignored by router
└── dashboard/
    ├── _utils.ts      # Ignored by router
    └── index.tsx      # /dashboard
```

## Reserved UI Files

Dex recognizes special route UI files in `web/pages/` so you can customize loading, error, and missing-route states:

- `web/pages/_loading.tsx` — Shown while a lazy route or suspended data loader is pending.
- `web/pages/_error.tsx` — Error boundary fallback when a route fails to load or render.
- `web/pages/_not-found.tsx` or `web/pages/404.tsx` — Fallback view when no route matches the URL.

## Next

Learn how to compose pages, layouts, server loaders, and head metadata in [Pages and Layouts](./pages-and-layouts).
