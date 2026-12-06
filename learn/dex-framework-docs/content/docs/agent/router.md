---
title: "Router"
description: "Agent reference for Dex file-based routing, generated manifests, loaders, and client hooks."
---

# `@dex/router` (Agent Reference)

`@dex/router` scans `web/pages/` and `web/layouts/`, emits generated TypeScript and JSON route manifests, and renders matching pages and nested layouts in the browser or during pre-rendering.

## Key Locations

- Route and layout generator: `framework/packages/router/src/generate.ts`
- Generator CLI: `framework/packages/router/src/cli.ts`
- Client runtime (`<FileRouter />`, `<Link />`, hooks): `framework/packages/router/src/client/router.tsx`
- Default generated outputs: `.dex/generated/routes.ts`, `.dex/generated/manifest.json`, `.dex/generated/layouts.ts`

## What the Router Expects

- Page components live in `web/pages/` and export `default`.
- Optional page exports: `metadata` (including `renderStrategy`, `title`, `description`, `ogImage`), `loader` (server-only data function), and `layout` (a layout name string matching `web/layouts/<name>.tsx`, e.g. `export const layout = 'blog'`, or a function returning that string).
- Layouts live in `web/layouts/` (`web/layouts/global.tsx` wraps all routes automatically; named layouts such as `web/layouts/blog.tsx` are opt-in and apply only when a page exports `layout = 'blog'`).
- Files and folders starting with `_` are ignored by route generation.
- Reserved fallback UI files live at `web/loading.tsx`, `web/error.tsx`, and `web/not-found.tsx`.

## Client Exports (`@dex/router/client`)

- Components: `<FileRouter />`, `<Link />`, `<Head />`, `<RouterErrorBoundary />`, `RouterContext`, `createStaticRouterState`
- Hooks: `useNavigate()`, `useIsNavigating()`, `useRouterState()`, `usePrefetch()`, `useParams()`, `useQuery()`, `useLocation()`, `useLoaderData()`

## See Also

- [Routing Guide](../routing/): Routing rules, dynamic segments, and navigation
- [Conventions](../conventions/): Naming and export rules
- [Server Package Reference](../packages/server): How the server handles rendered pages and `/__dex/data`
