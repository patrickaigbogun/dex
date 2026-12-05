---
title: "Pages and Layouts"
description: "Write pages with server loaders, select rendering strategies, compose layouts, and manage head metadata."
---

# Pages and Layouts

Every route file in `web/pages/` exports a page component as `default`. Alongside that component, a page can export `metadata`, `layout`, and a server-only `loader` function.

## Basic Page

A minimal page exports a single component:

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

When a page needs data from the server before rendering or during client navigation, export a `loader` function. Inside your component, read the returned JSON data with `useLoaderData()`:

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

`LoaderContext` gives you what you need to inspect the incoming request:

- `params`: Dynamic route parameters captured from the URL.
- `query`: Standard `URLSearchParams` for reading query strings.
- `request`: The incoming `Request` object.
- `url`: Parsed `URL` instance.
- `cookies`: Helper for reading cookies on the request.

Any server-only imports used exclusively inside `loader` are stripped from browser bundles automatically.

## Page Metadata and `<Head />`

Dex gives you three clear ways to manage `<title>`, `<meta>`, Open Graph, and Twitter Card tags:

1. **Static `metadata` export**: Used at build time for `ssg` and on each request for `ssr`, `isr`, and `ppr`:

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

2. **Declarative `<Head />` component**: Place `<Head />` directly inside your JSX when tags depend on data returned by `loader()`:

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

3. **`useHead()` hook**: Imperatively updates `document.title` and `<meta>` tags in the browser and restores the previous values when the component unmounts.

## Per-Page Rendering Strategies

You can override your project's default `renderStrategy` on any page by setting it in `metadata`:

- `'spa'`: Renders only in the browser on the client.
- `'ssg'`: Pre-renders static HTML once during `dex build`.
- `'ssr'`: Renders on the server on every request.
- `'isr'`: Serves cached HTML and refreshes it in the background after `revalidate` seconds:

```tsx
export const metadata: Metadata = {
  renderStrategy: 'isr',
  revalidate: 60,
}
```

- `'ppr'`: Serves an immediate static shell from build time and streams dynamic `<Suspense>` regions on request.

## Layouts

Create `web/layouts/global.tsx` to wrap every page in your application. When a section needs its own navigation or sidebar, add a named layout such as `web/layouts/dashboard.tsx` and select it from the page:

```tsx
// web/pages/billing.tsx
import type { LayoutSelector } from '@dex/router'

export const layout: LayoutSelector = 'dashboard'

export default function BillingPage() {
  return <div>Billing settings</div>
}
```

## Next

Continue to [Configuration](./configuration) to see how `config/` keeps your core settings, adapters, and deployments organized.
