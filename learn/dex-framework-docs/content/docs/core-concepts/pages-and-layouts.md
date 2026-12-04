---
title: "Pages and Layouts"
description: "Write pages with server loaders, select rendering strategies, compose layouts, and manage head metadata."
---

# Pages and Layouts

Every route in `web/pages/` exports a React component as `default`. Alongside the component, you can export `metadata`, `layout`, and a server-only `loader` function.

## Basic Page

```tsx
// web/pages/about.tsx
export default function AboutPage() {
  return (
    <main className="max-w-2xl mx-auto p-6">
      <h1 className="text-3xl font-semibold">About Us</h1>
      <p>Welcome to our application.</p>
    </main>
  )
}
```

## Server Data Loading with `loader()` and `useLoaderData()`

Export `loader` from a page to run code exclusively on the server before rendering or during client navigation. Read the returned JSON data inside your component with `useLoaderData()`:

```tsx
// web/pages/dashboard.tsx
import type { LoaderContext, Metadata } from '@dex/router'
import { useLoaderData } from '@dex/router/client'

export const metadata: Metadata = {
  title: 'Dashboard',
  renderStrategy: 'ssr',
}

export async function loader({ query, cookies }: LoaderContext) {
  const filter = query.get('filter') ?? 'all'
  const theme = cookies?.get('theme') ?? 'light'

  return {
    filter,
    theme,
    items: ['Task A', 'Task B'],
  }
}

export default function DashboardPage() {
  const { filter, theme, items } = useLoaderData<{
    filter: string
    theme: string
    items: string[]
  }>()

  return (
    <main className="p-6">
      <h1>Dashboard ({filter}, {theme})</h1>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </main>
  )
}
```

`LoaderContext` gives you:

- `params` — Dynamic route parameters from the URL.
- `query` — Standard `URLSearchParams` for query strings.
- `request` — The incoming `Request` object.
- `url` — Parsed `URL` instance.
- `cookies` — Bun's `Bun.CookieMap` for reading request cookies cleanly.

Any server-only imports used only by `loader` are automatically stripped from client browser bundles.

## Page Metadata and React 19 `<Head />`

Dex gives you three ways to manage `<title>`, `<meta>`, Open Graph, and Twitter Card tags:

1. **Static `metadata` export** — Used at build time for SSG and at request time for SSR, ISR, and PPR:

```tsx
import type { Metadata } from '@dex/router'

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'Simple, transparent plans.',
  ogImage: '/images/pricing-og.png',
  twitterCard: 'summary_large_image',
  renderStrategy: 'ssg',
}
```

2. **Declarative `<Head />` component** — Leverages React 19 native metadata hoisting inside JSX, ideal when metadata depends on loader data:

```tsx
import { Head, useLoaderData } from '@dex/router/client'

export default function ArticlePage() {
  const article = useLoaderData<{ title: string; summary: string; slug: string }>()

  return (
    <article>
      <Head
        title={`${article.title} | Blog`}
        description={article.summary}
        canonical={`https://example.com/blog/${article.slug}`}
      >
        <meta name="author" content="Editorial Team" />
      </Head>
      <h1>{article.title}</h1>
    </article>
  )
}
```

3. **`useHead()` hook** — Imperatively updates `document.title` and `<meta>` tags on the client and restores them on unmount.

## Per-Page Rendering Strategies

Override the app's default `renderStrategy` in `metadata`:

- `'spa'` — Client-side rendering only.
- `'ssg'` — Pre-rendered once at build time.
- `'ssr'` — Rendered on the server on every request.
- `'isr'` — Cached on the server and revalidated in the background after `revalidate` seconds:

```tsx
export const metadata: Metadata = {
  renderStrategy: 'isr',
  revalidate: 60,
}
```

- `'ppr'` — Partial Prerendering: serves an immediate static shell from build time and streams dynamic `<Suspense>` boundaries on request.

## Layouts

Create `web/layouts/global.tsx` to wrap every page in your application, and add named layouts like `web/layouts/dashboard.tsx` for sections that share sidebars or navigation:

```tsx
// web/pages/billing.tsx
import type { LayoutSelector } from '@dex/router'

export const layout: LayoutSelector = 'dashboard'

export default function BillingPage() {
  return <div>Billing settings</div>
}
```

## Next

Continue to [Configuration](./configuration) to see how `config/` controls routing, server security, logging, adapters, and deployments.
