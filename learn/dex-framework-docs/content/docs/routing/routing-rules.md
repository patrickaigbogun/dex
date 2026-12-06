---
title: "Routing Rules"
description: "How files in web/pages/ map to URLs, how route precedence is resolved, and which files are ignored."
---

# Routing Rules

Dex uses file-based routing. The folder structure you create under `web/pages/` becomes your application's URL map, so you can look at your directory tree and know where every route lives.

## Basic Patterns

| File | Route |
|---|---|
| `web/pages/index.tsx` | `/` |
| `web/pages/about.tsx` | `/about` |
| `web/pages/blog/index.tsx` | `/blog` |
| `web/pages/blog/posts.tsx` | `/blog/posts` |

Route files must use the `.tsx` extension. An `index.tsx` file maps to the root path of its folder.

## Dynamic Routes

Wrap a filename or folder name in square brackets with `[param]` to capture URL segments:

| File | Route | Example |
|---|---|---|
| `web/pages/users/[id].tsx` | `/users/:id` | `/users/123` |
| `web/pages/blog/[year]/[month]/[slug].tsx` | `/blog/:year/:month/:slug` | `/blog/2026/01/hello` |

### Accessing Params

Read matched route parameters inside a page component with `useParams()`:

```tsx
import { useParams } from '@dex/router/client'

export default function Post() {
  const { year, month, slug } = useParams<{
    year: string
    month: string
    slug: string
  }>()

  return (
    <article>
      <h1>{slug}</h1>
      <p>Published: {month}/{year}</p>
    </article>
  )
}
```

## Catch-All Routes

Use `[...param]` when a page needs to match any remaining path depth:

| File | Route |
|---|---|
| `web/pages/[...slug].tsx` | `/*` |
| `web/pages/docs/[...slug].tsx` | `/docs/*` |

```tsx
// web/pages/[...slug].tsx
import { useParams } from '@dex/router/client'

export default function CatchAll() {
  const { slug } = useParams<{ slug: string[] }>()
  return <h1>Not found: {slug?.join('/') || '/'}</h1>
}
```

## Ignore Rules and Symlink Safety

Both `generateFsRoutes` and `generateLayouts` filter directories carefully as they scan your project:

- **Underscore (`_`) prefix**: Any file or directory whose name starts with `_` is ignored. Use this to keep helpers, components, or private modules right beside the pages that use them.
- **Symbolic links**: Symbolic links (`isSymbolicLink()`) are skipped automatically during directory traversal to avoid loops or paths escaping `web/pages/` and `web/layouts/`.
- **Type declarations**: In `web/layouts/`, `.d.ts` files are excluded so only `.tsx` and `.ts` modules are registered.

| Entry | Status | Reason |
|---|---|---|
| `web/pages/_private.tsx` | Ignored | `_`-prefixed file |
| `web/pages/_utils/helper.tsx` | Ignored | `_`-prefixed directory |
| `web/pages/shared -> ../../shared` | Ignored | Symbolic link |

## Route Precedence and Ranking

`sortRoutesByPrecedence` orders routes deterministically using segment specificity scoring (`getSegmentScore` and `compareRouteSegments`):

1. **Static segments (`kind: 'static'`, Score = 3)**: Exact path matches, such as `/posts/new`.
2. **Dynamic param segments (`kind: 'param'`, Score = 2)**: Named parameters, such as `/posts/[slug]`.
3. **Catch-all segments (`kind: 'catchAll'`, Score = 1)**: Rest parameters, such as `/posts/[...all]`.

When two segments at the same position share a score, Dex compares their `value` or `name` lexicographically with `localeCompare`, prefers routes with more segments, and breaks any remaining tie with `path.localeCompare(...)`.

### Example Ordering

| Specificity Order | Route File | Pattern | Matches Example |
|---|---|---|---|
| **1 (Highest)** | `web/pages/posts/new.tsx` | `/posts/new` | `/posts/new` |
| **2** | `web/pages/posts/[slug].tsx` | `/posts/:slug` | `/posts/announcing-dex` |
| **3 (Lowest)** | `web/pages/posts/[...all].tsx` | `/posts/*` | `/posts/2026/09/21/deep-dive` |

This guarantees that a static page like `/posts/new` always wins before a dynamic `[slug]` route.

## Generated Output

When you run `dex-router generate` or `bun run build`, Dex writes the route table to `.dex/generated/routes.ts` and `.dex/generated/manifest.json` (along with `.dex/generated/layouts.ts` for layouts):

```ts
import type { Route } from '@dex/router'

export const routes: Route[] = [
  {
    file: 'posts/new.tsx',
    path: '/posts/new',
    segments: [
      { kind: 'static', value: 'posts' },
      { kind: 'static', value: 'new' },
    ],
    importPage: () => import('../../web/pages/posts/new.tsx'),
  },
  {
    file: 'posts/[slug].tsx',
    path: '/posts/[slug]',
    segments: [
      { kind: 'static', value: 'posts' },
      { kind: 'param', name: 'slug' },
    ],
    importPage: () => import('../../web/pages/posts/[slug].tsx'),
  },
]
```

Leave generated files unedited, as `dex-router generate` and `dex-router watch` overwrite them automatically.

## Subdomain Prefix Mapping

When you configure `subdomains` in `config/core/router.ts` (or `config/core/index.ts`) and pass them to `<FileRouter subdomains={...} />`, a subtree such as `web/pages/blog/` can be served directly on `blog.example.com/*` while keeping standard file-based routing intact. See [Client Navigation](./client-navigation#subdomain-routing) for how links and paths behave on a subdomain.

## See Also

- [Dynamic Routes](./dynamic-routes): Capturing route parameters in components and loaders.
- [Layouts](./layouts): Layout composition and page metadata.
- [Client Navigation](./client-navigation): `<Link />`, `<FileRouter />`, and subdomain routing.
- [Router Package Reference](../packages/router): Full router API reference.
