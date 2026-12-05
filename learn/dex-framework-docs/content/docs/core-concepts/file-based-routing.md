---
title: "File-Based Routing"
description: "How files and folders inside web/pages/ map automatically to application routes."
---

# File-Based Routing

Dex maps files inside `web/pages/` directly to URL routes. When you add a `.tsx` file, it becomes reachable in both local development and production without editing a separate route table.

## Basic Routes

Top-level files map directly to paths of the same name, with `index.tsx` serving as the home route:

| File Path | URL Route |
|---|---|
| `web/pages/index.tsx` | `/` |
| `web/pages/about.tsx` | `/about` |
| `web/pages/pricing.tsx` | `/pricing` |

## Nested Routes

Folders create nested URL segments, and an `index.tsx` file inside a folder acts as that folder's root route:

| File Path | URL Route |
|---|---|
| `web/pages/blog/index.tsx` | `/blog` |
| `web/pages/blog/archive.tsx` | `/blog/archive` |
| `web/pages/settings/profile.tsx` | `/settings/profile` |

## Dynamic and Catch-All Routes

Use square brackets for dynamic route segments, and `[...param]` when you want to match multiple nested segments:

| File Path | URL Pattern | Example URL |
|---|---|---|
| `web/pages/users/[id].tsx` | `/users/:id` | `/users/42` |
| `web/pages/docs/[...slug].tsx` | `/docs/*` | `/docs/router/layouts` |

You can read captured values inside your page component with `useParams()`, or inside a server `loader()` through `ctx.params`.

## Co-locating Helpers and Components

Any file or folder whose name starts with an underscore `_` is ignored by the router. This lets you keep page-specific components, hooks, or helpers right next to the routes that use them without turning them into URLs:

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

Dex recognizes special underscore-prefixed files in `web/pages/` for loading, error, and missing-route views:

- `web/pages/_loading.tsx`: Shown while a lazy route or suspended data loader is pending.
- `web/pages/_error.tsx`: Fallback boundary shown when a route fails to load or render.
- `web/pages/_not-found.tsx` or `web/pages/404.tsx`: Fallback view shown when no route matches the URL.

## Next

Continue to [Pages and Layouts](./pages-and-layouts) to see how pages load data, configure rendering modes, and share layouts.
