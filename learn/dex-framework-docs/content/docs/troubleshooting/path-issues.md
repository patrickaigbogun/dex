---
title: "Path Issues"
description: "Resolve 404 errors on refresh, config path mismatches, and dynamic route matching issues."
---

# Path and Routing Issues

Routing bugs often look mysterious at first, especially when a link works in the browser but fails after a hard refresh. Most path issues trace back to one of a few clear causes.

## 404 After Refreshing the Browser

A page loads cleanly when you click a `<Link>`, then returns `404` when you reload the browser tab.

That means the browser asked the server directly for `/about` or `/users/123`, and the server did not fall back to the frontend shell. Check two things:

1. Make sure `DEX_API_ONLY` is not set to `1` or `true` in your environment, because API-only mode turns off HTML fallback.
2. If you built a custom server entry using `@dex/server`, make sure `dexSpaFallback` is mounted after your API routes:

```ts
import { dexSpaFallback } from '@dex/server'

app.use(
  dexSpaFallback({
    indexHtmlPath: 'build/index.html',
  })
)
```

## Routes Not Generating

When `bunx dex-router generate` finds no pages:

- Confirm that `web/pages/` exists and contains `.tsx` files.
- Check `pagesDir` in `config/core/router.ts` (or `dex.config.ts`) if you moved your pages to a custom folder.
- Run `bun install` if the `@dex/router` package is missing.

## Configuration Paths Not Taking Effect

If changes to `pagesDir` or `layoutsDir` appear to be ignored:

- Check whether you passed CLI flags such as `--pagesDir` that override your config file.
- Verify your configuration lives in `config/core/` or `dex.config.ts` at the project root.
- Restart `dex start` after changing folder paths in config.

## Dynamic Route Not Matching

If `/users/123` does not render `web/pages/users/[id].tsx`:

- Confirm the file name uses square brackets (`[id].tsx`) rather than parentheses or colon syntax.
- Read the parameter with the exact same name in your component:

```tsx
import { useParams } from '@dex/router/client'

export default function UserPage() {
  const { id } = useParams<{ id: string }>()
  return <h1>User {id}</h1>
}
```

- Check for a static route at the same level, because static paths always match before dynamic ones.

## Catch-All Route Matching Too Much

If `[...slug].tsx` handles paths you expected another page to serve:

- Place specific routes such as `web/pages/admin.tsx` alongside the catch-all file so Dex ranks static and single-parameter routes ahead of `[...slug].tsx`.
- Scope catch-all routes to a subdirectory such as `web/pages/docs/[...slug].tsx` instead of the root when you only need to match one section.
- Check for duplicate route files mapping to the same path.

## See Also

- [Routing Rules](../routing/routing-rules): Route precedence, dynamic segments, and ignore rules.
- [Server Package Reference](../packages/server): How `dexSpaFallback` serves `index.html` and pre-rendered pages.
