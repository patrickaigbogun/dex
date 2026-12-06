---
title: "Rendering"
description: "Configure spa, ssg, ssr, isr, and ppr rendering strategies, set per-page overrides, and load data with loader() and useLoaderData()."
---

# Rendering

Different pages in the same application have different needs. A marketing landing page rarely changes, an account dashboard depends on the current user session, and a product catalog changes periodically. Dex supports five rendering strategies (`spa`, `ssg`, `ssr`, `isr`, and `ppr`) so you can pick a project-wide default and override individual pages when needed.

## Rendering Strategies

| Strategy | Where It Renders | When HTML Is Built | Best For |
|---|---|---|---|
| `spa` | Browser | Client mount | Internal tools, highly interactive apps without SEO requirements |
| `ssg` | Build time (`dex build`) | Once per deploy | Marketing pages, docs, changelogs, static routes |
| `ssr` | Server | On every request | User dashboards, search results, personalized pages |
| `isr` | Server + cache | First request, then revalidated in the background | Blogs, catalogs, public feeds with periodic updates |
| `ppr` | Build shell + streamed holes | Static shell at build time, `<Suspense>` content per request | Pages mixing static chrome with live per-request data |

## Project Default (`config/core/index.ts`)

Set the default `renderStrategy` for your entire application in `config/core/index.ts` (or in `config/core/build.ts` imported into `config/core/index.ts`). If omitted, Dex defaults to `'spa'`.

```ts
// config/core/index.ts
import {
  defineApiConfig,
  defineBuildConfig,
  defineConfig,
  defineRouterConfig,
  defineServerConfig,
} from '@dex/core'

const build = defineBuildConfig({
  mode: 'spa',
  renderStrategy: 'ssr',
  outDir: 'build',
})

const router = defineRouterConfig({
  pagesDir: 'web/pages',
  layoutsDir: 'web/layouts',
})

const server = defineServerConfig({
  port: 7990,
})

const api = defineApiConfig({
  prefix: '/api',
})

export default defineConfig({
  ...build,
  ...server,
  ...router,
  ...api,
  build,
  server,
  router,
  api,
})
```

## Per-Page Override (`metadata.renderStrategy`)

Any page can override the project default by exporting `metadata` with `renderStrategy`. For `isr`, also set `revalidate` to the cache window in seconds (default `60`).

```tsx
// web/pages/pricing.tsx
import type { Metadata } from '@dex/router'

export const metadata: Metadata = {
  title: 'Pricing',
  renderStrategy: 'ssg',
}

export default function PricingPage() {
  return (
    <main>
      <h1>Pricing</h1>
      <p>Static HTML generated once during dex build.</p>
    </main>
  )
}
```

## Loading Server Data (`loader` and `useLoaderData`)

Export an async `loader` function from a page to fetch data on the server, then read that data inside the component with `useLoaderData()` from `@dex/router/client`.

Dex invokes `loader` with a `LoaderContext` containing:

- `params`: Matched dynamic route parameters (`[id]`, `[...slug]`).
- `query`: `URLSearchParams` from the request URL.
- `request`: The incoming `Request` object.
- `url`: The parsed `URL` object.
- `cookies`: `Bun.CookieMap` for reading request cookies (note that `isr` loaders receive an empty cookie map so cached HTML is not tied to one user).

On the initial document request, Dex embeds the serialized payload safely into the HTML. When the user navigates to the page later via `<Link />`, the client router fetches the loader result from `/__dex/data` automatically so `useLoaderData()` behaves identically.

### SSR Example

Use `ssr` when every request needs fresh data or depends on user cookies and headers:

```tsx
// web/pages/projects/[id].tsx
import type { LoaderContext, Metadata } from '@dex/router'
import { useLoaderData } from '@dex/router/client'

type ProjectData = {
  id: string
  name: string
  updatedAt: string
}

export const metadata: Metadata = {
  title: 'Project Overview',
  renderStrategy: 'ssr',
}

export async function loader({ params, cookies }: LoaderContext): Promise<ProjectData> {
  const session = cookies?.get('session')
  const project = await fetchProject(String(params.id), session)

  return {
    id: project.id,
    name: project.name,
    updatedAt: new Date().toISOString(),
  }
}

export default function ProjectPage() {
  const project = useLoaderData<ProjectData>()

  return (
    <main>
      <h1>{project.name}</h1>
      <p>Last fetched: {project.updatedAt}</p>
    </main>
  )
}
```

### ISR Example

Use `isr` when you want cached HTML speed without rebuilding the app on every content update. Within `revalidate` seconds, visitors receive the cached page (`HIT`). Once expired, the next visitor still receives the cached response immediately (`STALE`) while Dex regenerates the page in the background:

```tsx
// web/pages/changelog.tsx
import type { Metadata } from '@dex/router'
import { useLoaderData } from '@dex/router/client'

type Release = {
  version: string
  summary: string
}

export const metadata: Metadata = {
  title: 'Changelog',
  renderStrategy: 'isr',
  revalidate: 300,
}

export async function loader(): Promise<{ releases: Release[] }> {
  const res = await fetch('https://api.example.com/releases')
  return res.json()
}

export default function ChangelogPage() {
  const { releases } = useLoaderData<{ releases: Release[] }>()

  return (
    <main>
      <h1>Changelog</h1>
      <ul>
        {releases.map((item) => (
          <li key={item.version}>
            <strong>{item.version}</strong>: {item.summary}
          </li>
        ))}
      </ul>
    </main>
  )
}
```

### SSG Example

Use `ssg` for static routes that have no `[param]` segments and do not change between deploys. During `dex build`, Dex pre-renders the route to static HTML and serves it directly in production:

```tsx
// web/pages/about.tsx
import type { Metadata } from '@dex/router'

export const metadata: Metadata = {
  title: 'About',
  description: 'Company overview',
  renderStrategy: 'ssg',
}

export default function AboutPage() {
  return (
    <main>
      <h1>About</h1>
      <p>Served straight from pre-rendered HTML.</p>
    </main>
  )
}
```

### PPR Example

Use `ppr` (Partial Prerendering) when a static route has stable page chrome alongside slow or request-specific data. During `dex build`, Dex pre-renders the outer shell up to `<Suspense>` boundaries. At request time, Dex sends that static shell right away without waiting for `loader()` to resolve, then streams the suspended region as `useLoaderData()` completes:

```tsx
// web/pages/status.tsx
import { Suspense } from 'react'
import type { Metadata } from '@dex/router'
import { useLoaderData } from '@dex/router/client'

type StatusData = {
  healthy: boolean
  activeUsers: number
}

export const metadata: Metadata = {
  title: 'System Status',
  renderStrategy: 'ppr',
}

export async function loader(): Promise<StatusData> {
  const res = await fetch('https://api.example.com/status')
  return res.json()
}

function LiveMetrics() {
  const data = useLoaderData<StatusData>()
  return (
    <p>
      Status: {data.healthy ? 'Operational' : 'Degraded'} ({data.activeUsers} active)
    </p>
  )
}

export default function StatusPage() {
  return (
    <main>
      <header>
        <h1>System Status</h1>
        <p>Live service health and traffic overview.</p>
      </header>
      <Suspense fallback={<p>Checking live metrics...</p>}>
        <LiveMetrics />
      </Suspense>
    </main>
  )
}
```

### SPA Example

With `spa`, the browser downloads the client bundle and renders components on mount. Keep data fetching in client hooks or API calls, and wrap browser-only widgets (charts, canvas editors, `localStorage` readers) in `<ClientOnly>` when mixing with pre-rendered pages:

```tsx
// web/pages/playground.tsx
import type { Metadata } from '@dex/router'
import { useEffect, useState } from 'react'

export const metadata: Metadata = {
  title: 'Playground',
  renderStrategy: 'spa',
}

export default function PlaygroundPage() {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    setReady(true)
  }, [])

  return <main>{ready ? 'Interactive workspace ready.' : 'Initializing...'}</main>
}
```

## Choosing a Strategy

- Pick **`ssg`** for static marketing pages, documentation, and landing pages that only change when you deploy.
- Pick **`isr`** for public, cacheable pages backed by a database or CMS where updates can arrive every few minutes without a full rebuild.
- Pick **`ssr`** for dynamic routes (`[id]`), authenticated views, or pages whose HTML depends on cookies, headers, or live query parameters.
- Pick **`ppr`** for static URLs where visitors should see the page frame immediately while a slower `<Suspense>` section streams in behind it.
- Pick **`spa`** for authenticated dashboards or interactive tools where initial HTML indexing does not matter.

## Next

- [SEO](../seo/): Configuring metadata tags, `<Head />`, Google Fonts, and crawlable HTML.
- [Static Generation Recipe](../recipes/static-generation): Inspecting `dex build` output for pre-rendered pages.
