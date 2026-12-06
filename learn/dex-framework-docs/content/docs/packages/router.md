---
title: "Reference"
description: "Complete API reference for @dex/router/client and @dex/router components, hooks, types, and generators."
---

# Router API Reference

This page lists the components, hooks, types, and route utilities exported by `@dex/router/client` and `@dex/router`.

## Client API (`@dex/router/client`)

### `<Link />`

Client-side navigation link that renders an `<a>` element with History API navigation, URL scheme sanitization, subdomain href rewriting, and Data Saver-aware prefetching.

```tsx
import { Link } from '@dex/router/client'

<Link to="/about" prefetch="intent" className="nav-link">
  About
</Link>
```

#### Props (`LinkProps`)

- `to?: string`: Destination path or URL.
- `href?: string`: Alternative destination prop used when `to` is omitted. Throws an error at runtime if neither `to` nor `href` is a `string`.
- `replace?: boolean`: Replaces the current history entry instead of pushing a new one.
- `prefetch?: 'intent' | 'render' | 'none' | boolean`: Prefetch strategy (defaults to `'intent'`):
  - `'intent'`: Prefetches route and layout modules on hover (debounced by 65ms) or focus.
  - `'render'`: Prefetches immediately when mounted.
  - `'none'` or `false`: Disables prefetching.
  - Automatically disabled when `navigator.connection.saveData` is `true`.
- Standard `React.AnchorHTMLAttributes<HTMLAnchorElement>` (`target`, `rel`, `className`, `onClick`, and so on). When `target="_blank"`, `noopener noreferrer` is merged into `rel`. Unsafe schemes (`javascript:`, `data:`, `vbscript:`, control-char bypasses, `//`, `/\`) render `href="#"` and are blocked on click.

### `<FileRouter />`

Root router component that resolves matching pages, metadata, layouts, subdomain mounts, concurrent transitions, and render error boundaries.

```tsx
import { FileRouter } from '@dex/router/client'
import { routes } from '../../.dex/generated/routes'
import { layouts } from '../../.dex/generated/layouts'
import GlobalLayout from '../../web/layouts/global'

<FileRouter
  routes={routes}
  layouts={layouts}
  GlobalLayout={GlobalLayout}
  subdomains={{ blog: '/blog' }}
  notFound={<div>Page Not Found</div>}
  loading={<div>Loading...</div>}
  loadingDelayMs={150}
  error={({ error }) => <div>Load error: {String(error)}</div>}
  errorBoundary={({ error, reset }) => (
    <div>
      <p>{String(error)}</p>
      <button onClick={reset}>Try again</button>
    </div>
  )}
/>
```

#### Props (`FileRouterProps`)

- `routes: Route[]`: Generated route records.
- `layouts?: Record<string, () => Promise<LayoutModule>>`: Generated lazy layout map.
- `GlobalLayout?: React.ComponentType<{ children: React.ReactNode }>`: Outer application shell component.
- `notFound?: React.ReactNode`: Rendered when no route matches (defaults to a styled 404 page).
- `loading?: React.ReactNode`: Initial mount placeholder before the first route loads, wrapped in `DelayedFallback` (`delayMs={150}` by default).
- `loadingDelayMs?: number`: Milliseconds to wait before rendering the `loading` fallback (defaults to `150`).
- `error?: React.ComponentType<{ error: unknown; reset?: () => void }>`: Rendered when an async page or layout import fails.
- `errorBoundary?: React.ComponentType<{ error: unknown; reset: () => void }>`: Custom fallback passed to `<RouterErrorBoundary />` for synchronous render errors.
- `subdomains?: Record<string, string>`: Map of subdomain labels to internal route prefixes, such as `{ blog: '/blog' }`.

### `<Redirect />`

Declaratively navigates to another route on mount and renders `null`:

```tsx
import { Redirect } from '@dex/router/client'

<Redirect to="/login" replace />
```

- `to: string`: Destination path or URL.
- `replace?: boolean`: Replaces the current browser history entry instead of pushing a new one (defaults to `true`).

### `<DelayedFallback />`

Delays rendering its loading fallback until `delayMs` milliseconds have elapsed so fast route transitions or module loads do not flash a spinner:

```tsx
import { DelayedFallback } from '@dex/router/client'

<DelayedFallback delayMs={150}>
  <div>Loading...</div>
</DelayedFallback>
```

- `delayMs?: number`: Delay in milliseconds before displaying `children` (defaults to `150`).
- `children?: React.ReactNode`: Custom fallback UI (defaults to the built-in styled `Loading...` view).

### `<Head />`, `useHead()`, and `applyMetadata()`

Manage document `<title>`, `<meta>`, and `<link rel="canonical">` tags declaratively or imperatively using `Metadata` fields:

```tsx
import { Head } from '@dex/router/client'

<Head
  title="Pricing"
  description="Plans and usage limits"
  canonical="https://example.com/pricing"
  twitterCard="summary_large_image"
/>
```

- `<Head {...props} />`: Accepts `Metadata` fields plus `canonical?: string` and `children?: React.ReactNode`, rendering React 19 hoisted `<title>`, `<meta>`, and `<link>` elements with URL scheme sanitization.
- `useHead(meta?: Metadata): void`: Imperatively applies `Metadata` to `document.title` and `<meta>` tags inside an effect, cleaning up created tags and restoring the previous title on unmount.
- `applyMetadata(meta?: Metadata): void`: Immediately applies `Metadata` to `document.title` and `<meta>` tags in the DOM.

### `<RouterErrorBoundary />`

Error boundary wrapping rendered router views inside `<FileRouter />`. It catches synchronous render errors, logs them via `console.error`, and clears its error state automatically whenever `resetKey` changes.

```tsx
import { RouterErrorBoundary } from '@dex/router/client'

<RouterErrorBoundary
  resetKey={pathname}
  fallback={({ error, reset }) => (
    <button onClick={reset}>Recover from {String(error)}</button>
  )}
>
  {children}
</RouterErrorBoundary>
```

#### Props (`RouterErrorBoundaryProps`)

- `children: React.ReactNode`: Child subtree protected by the boundary.
- `fallback?: React.ComponentType<{ error: unknown; reset: () => void }>`: Fallback component rendered after an error.
- `resetKey?: string`: Resets `hasError` and `error` automatically whenever this key changes.

### `RouterContext` and `createStaticRouterState(pathname, params?)`

Creates a static `RouterState` for pre-rendering (used automatically by `dexPrerender`) so `useLocation()`, `useParams()`, `useQuery()`, `useRouterState()`, and `<Link />` work outside a browser environment.

```tsx
import { RouterContext, createStaticRouterState } from '@dex/router/client'

const state = createStaticRouterState('/blog/hello?tab=comments', { slug: 'hello' })
// state = { pathname: '/blog/hello', search: '?tab=comments', hash: '', params: { slug: 'hello' }, query: URLSearchParams, isNavigating: false, navigate, prefetch, resolveHref }
```

### Hooks and Helpers

- `useNavigate(): (to: string, options?: NavigateOptions) => void`: Programmatic navigation (`{ replace?: boolean; scroll?: boolean }`).
- `useIsNavigating(): boolean`: `true` while a route transition or async page/layout load is pending.
- `useRouterState(): RouterState`: Returns `{ pathname, search, hash, params, query, isNavigating, navigate, prefetch, resolveHref }`.
- `usePrefetch(): (to: string) => Promise<void>`: Preloads a route's page and layout modules into memory.
- `useParams<T extends Params = Params>(): T`: Dynamic route parameters (`string` for `[param]`, `string[]` for `[...param]`).
- `useLocation(): { pathname: string; search: string; hash: string }`: Current URL location.
- `useQuery(): URLSearchParams`: Current query parameters.
- `useLoaderData<T = any>(): T`: Reads loader data from `LoaderDataContext` (SSR or client navigation fetch) or falls back to hydrated DOM data on initial client mount.
- `readHydratedLoaderData<T = any>(): T | undefined`: Reads and parses hydrated loader JSON from `<script id="__dex-loader-data" type="application/json">`.
- `<Outlet<T> context?: T />` and `useOutletContext<T>(): T`: Pass and consume layout context.
- `<ClientOnly fallback?: React.ReactNode />` and `clientOnly(Component, fallback?)`: Defer browser-only rendering until after client mount.

### Subdomain and URL Utilities (`@dex/router/client`)

- `resolveSubdomainMount(subdomains?: Record<string, string>): string | null`: Returns the normalized mount prefix for the active browser subdomain (returns `null` on SSR, `localhost`, IPv4, or `host:port`).
- `toInternalPathname(browserPathname: string, mountPrefix: string | null): string`: Prepends `mountPrefix` to a browser pathname when needed.
- `toExternalPathname(pathname: string, mountPrefix: string | null): string`: Strips `mountPrefix` for display in the browser URL bar or subdomain links.
- `toExternalHref(to?: string, mountPrefix?: string | null): string`: Rewrites same-origin hrefs to external subdomain form.
- `resolveMainDomainSubdomainRedirect(pathname, search, hash, subdomains?): string | null`: Computes the canonical redirect URL when visiting a subdomain prefix on the main domain (skips `localhost`, `*.localhost`, IPv4, and `host:port`).
- `hasUnsafeScheme(to?: string): boolean`: Detects unsafe URL schemes (`javascript:`, `data:`, `vbscript:`, and similar) and protocol-relative `//` or `/\`.
- `normalizePathname(p: string): string`: Normalizes trailing slashes while preserving `'/'`.
- `splitPathname(pathname: string): string[]`: Splits a normalized pathname into non-empty segments.
- `matchRoute(segments: RouteSegment[], pathname: string): Params | null`: Matches a route's segment descriptors against a pathname.
- `findMatchingRoute(routes: Route[], pathname: string): { route: Route; params: Params } | null`: Finds the first matching route in a sorted list.

## Types and Server Generator API (`@dex/router`)

### `Metadata` and `RenderStrategy`

```ts
export type RenderStrategy = 'spa' | 'ssg' | 'ssr' | 'isr' | 'ppr'

export type Metadata = {
  title?: string
  description?: string
  renderStrategy?: RenderStrategy
  revalidate?: number
  ogTitle?: string
  ogDescription?: string
  ogImage?: string
  ogVideo?: string
  ogType?: string
  url?: string
  twitterCard?: 'summary' | 'summary_large_image' | 'player'
}
```

### `composeRoutes(app, routes)`

Chains an array of API route modules into a single typed app instance.

```ts
import type { Elysia } from 'elysia'
import { composeRoutes } from '@dex/router'
import health from './health'
import users from './users'

export function apiRoutes() {
  return <const App extends Elysia>(app: App) => composeRoutes(app, [health, users])
}
```

### `generateFsRoutes(options?)` and `generateLayouts(options?)`

Scan `web/pages` and `web/layouts` (ignoring `_`-prefixed entries and symbolic links) and emit `.dex/generated/{routes.ts,manifest.json,layouts.ts}` by default.

```ts
import { generateFsRoutes, generateLayouts } from '@dex/router'

await generateFsRoutes({
  pagesDir: 'web/pages',
  outTs: '.dex/generated/routes.ts',
  outJson: '.dex/generated/manifest.json',
})

await generateLayouts({
  layoutsDir: 'web/layouts',
  outTs: '.dex/generated/layouts.ts',
})
```

### `watchAndGenerate(options?)`

Watches `pagesDir` and `layoutsDir` for changes and regenerates routes and layouts (debounced by 120ms).

```ts
import { watchAndGenerate } from '@dex/router'

await watchAndGenerate({
  pagesDir: 'web/pages',
  layoutsDir: 'web/layouts',
  outRoutesTs: '.dex/generated/routes.ts',
  outRoutesJson: '.dex/generated/manifest.json',
  outLayoutsTs: '.dex/generated/layouts.ts',
})
```

### Precedence, Config, and Parsing Utilities

- `sortRoutesByPrecedence(routes)`: Sorts routes in-place by segment precedence (`static` = 3, `param` = 2, `catchAll` = 1).
- `compareRouteSegments(a, b)`: Comparator for two `RouteSegment[]` arrays.
- `getSegmentScore(seg)`: Returns `3` (`static`), `2` (`param`), or `1` (`catchAll`).
- `parseSegment(seg)`: Parses a segment string into a `RouteSegment`.
- `fileToRoute(relPosixNoExt)`: Converts a relative page file path into `{ path, segments }`.
- `fileToLayoutName(relPosixNoExt)`: Normalizes a layout file path into a layout identifier.
- `loadDexConfig(startDir?)` and `DEFAULT_PATHS`: Walks up from `startDir` (or `process.cwd()`), checking `config/core/index.{ts,js,mjs,json}` first, then `dex.config.{ts,js,mjs,json,cjs}` and `config/dex.config.{ts,js,mjs,json,cjs}`.

## See Also

- [Routing Rules](../routing/routing-rules): Route patterns and segment precedence.
- [Client Navigation](../routing/client-navigation): Navigation, error boundaries, and subdomain routing.
- [Layouts](../routing/layouts): Layout composition and page metadata.
