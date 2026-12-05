---
title: "File Conventions"
description: "Directory layout, route file naming, reserved UI files, and module exports in a Dex project."
---

# File Conventions

Every Dex project follows a predictable folder layout so both you and your coding agent can find pages, layouts, API endpoints, configuration, and logs without searching.

## Project Structure

```text
my-app/
├── config/
│   ├── core/          # Router, server, api, build, and plugin settings
│   ├── adapters/      # Optional db, auth, storage, mail, cache, and queue config
│   └── deploy/        # Optional deployment target config
├── routes/
│   └── api/           # Backend HTTP endpoints
├── web/
│   ├── pages/         # File-based React pages and optional server loaders
│   ├── layouts/       # Global and named layouts
│   ├── public/        # Static files and index.html
│   └── styles/        # Global CSS and Tailwind entry (index.css)
├── lib/
│   └── api.ts         # Typed API client setup
├── packages/          # Local workspace packages owned by your repo
├── .dex/
│   └── generated/     # Generated routes, manifest, layouts, and API types
└── logs/
    └── dex.log        # Rotating application and request logs
```

## Pages (`web/pages/`)

Every `.tsx` file inside `web/pages/` maps to a URL route:

| File | Route |
|------|-------|
| `web/pages/index.tsx` | `/` |
| `web/pages/about.tsx` | `/about` |
| `web/pages/blog/index.tsx` | `/blog` |
| `web/pages/users/[id].tsx` | `/users/:id` |
| `web/pages/docs/[...slug].tsx` | `/docs/*` |

## Layouts (`web/layouts/`)

Layouts wrap matching pages and preserve state across client navigations:

| File | Scope |
|------|-------|
| `web/layouts/global.tsx` | Wraps every page in the application |
| `web/layouts/blog.tsx` | Wraps routes under `/blog` and `/blog/*` |
| Page `layout` export | Wraps only that specific page component |

## Ignored Files and Folders

Any file or folder whose name starts with `_` is ignored by the router. Keep co-located components, hooks, and helpers right beside the pages that use them:

```text
web/pages/
├── index.tsx
├── _components/
│   └── Hero.tsx       # Ignored by router
└── dashboard/
    ├── _helpers.ts    # Ignored by router
    └── index.tsx      # /dashboard
```

## Reserved UI Files

Place these special files in `web/pages/` to customize fallback states across your app:

| File | Purpose |
|------|---------|
| `web/pages/_loading.tsx` | Shown while a lazy route or data loader is pending |
| `web/pages/_error.tsx` | Error boundary fallback when a route fails to load or render |
| `web/pages/_not-found.tsx` or `web/pages/404.tsx` | Fallback rendered when no route matches the URL |

## Export Rules

### Page Exports

A page module requires a `default` React component and may optionally export `metadata`, `loader`, and `layout`:

```tsx
import type { LoaderContext, Metadata } from '@dex/router'
import { useLoaderData } from '@dex/router/client'

export const metadata: Metadata = {
  renderStrategy: 'ssg',
  title: 'Page Title',
  description: 'Page description',
  ogImage: 'https://example.com/image.png',
}

export async function loader({ params, query }: LoaderContext) {
  return { id: params.id ?? 'default', filter: query.get('filter') }
}

export function layout({ children }: { children: React.ReactNode }) {
  return <section className="page-shell">{children}</section>
}

export default function Page() {
  const data = useLoaderData<{ id: string; filter: string | null }>()
  return <div>{data.id}</div>
}
```

### Layout Exports

A layout module in `web/layouts/` requires a `default` React component accepting `children`:

```tsx
export default function Layout({ children }: { children: React.ReactNode }) {
  return <div className="layout-shell">{children}</div>
}
```

## See Also

- [File-Based Routing](../core-concepts/file-based-routing): Route patterns and co-location
- [Pages and Layouts](../core-concepts/pages-and-layouts): Loaders, metadata, and layout composition
