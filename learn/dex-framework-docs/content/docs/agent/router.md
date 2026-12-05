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
- Optional page exports: `metadata` (including `renderStrategy`, `title`, `description`, `ogImage`), `loader` (server-only data function), and `layout` (per-page wrapper).
- Layouts live in `web/layouts/` (`global.tsx` wraps all pages; named files like `blog.tsx` wrap matching subtrees).
- Files and folders starting with `_` are ignored by route generation.
- Reserved fallback UI files live at `web/pages/_loading.tsx`, `web/pages/_error.tsx`, and `web/pages/_not-found.tsx` (or `404.tsx`).

## Client Exports (`@dex/router/client`)

- Components: `<FileRouter />`, `<Link />`, `<Head />`, `<RouterErrorBoundary />`, `RouterContext`, `createStaticRouterState`
- Hooks: `useNavigate()`, `useIsNavigating()`, `useRouterState()`, `usePrefetch()`, `useParams()`, `useQuery()`, `useLocation()`, `useLoaderData()`

## See Also

- [Router Guide](../router/): Routing rules, dynamic segments, and navigation
- [File Conventions](../reference/file-conventions): Naming and export rules
- [Server Guide](../server/): How the server handles rendered pages and `/__dex/data`
