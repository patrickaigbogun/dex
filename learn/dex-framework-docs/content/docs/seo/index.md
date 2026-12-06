---
title: "SEO"
description: "Configure static metadata exports, dynamic Head tags, canonical URLs, Google Fonts, and server/static rendering for search engines."
---

# SEO

Search engines and social link unfurlers read two things: the `<head>` metadata on a page and the HTML returned before client JavaScript executes. Dex handles both through static route `metadata`, the `<Head />` component, Google Fonts configuration, and rendering strategies (`ssg`, `ssr`, and `isr`).

## Static Route Metadata (`export const metadata`)

For pages whose title, description, and share preview stay constant, export a `metadata` object from the page module. During `ssg` builds as well as `ssr` and `isr` requests, Dex injects these tags directly into the HTML `<head>`:

```tsx
// web/pages/pricing.tsx
import type { Metadata } from '@dex/router'

export const metadata: Metadata = {
  renderStrategy: 'ssg',
  title: 'Pricing | Acme Cloud',
  description: 'Simple, predictable plans for teams of any size.',
  url: 'https://acme.example.com/pricing',
  ogTitle: 'Acme Cloud Pricing',
  ogDescription: 'Compare starter, team, and enterprise plans.',
  ogImage: 'https://acme.example.com/images/pricing-og.png',
  ogType: 'website',
  twitterCard: 'summary_large_image',
}

export default function PricingPage() {
  return (
    <main>
      <h1>Pricing</h1>
      <p>Choose a plan that fits your workload.</p>
    </main>
  )
}
```

What Dex generates from `metadata`:

- `title`: Sets `<title>` (falls back to `ogTitle` if `title` is omitted).
- `description` / `ogDescription`: Emits `meta[name="description"]`, `og:description`, and `twitter:description`.
- `ogTitle`: Emits `og:title` and `twitter:title` (falls back to `title`).
- `ogImage`: Emits `og:image` and `twitter:image` after validating the URL scheme.
- `ogType` and `url`: Emit `og:type` and `og:url`.
- `twitterCard`: Sets `twitter:card` (`'summary'`, `'summary_large_image'`, or `'player'`).

If you want `canonical` alongside static metadata or need a `<link rel="canonical">` tag emitted directly in rendered HTML, render `<Head />` inside your component as shown below.

## Dynamic `<Head />` Metadata

When a page loads titles, descriptions, or canonical URLs from a database or route parameters, import `<Head />` from `@dex/router/client`. Powered by React 19 native hoisting, `<Head />` moves `<title>`, `<meta>`, and `<link>` elements into `<head>` during server rendering and updates them on client navigation:

```tsx
// web/pages/blog/[slug].tsx
import type { LoaderContext, Metadata } from '@dex/router'
import { Head, useLoaderData } from '@dex/router/client'

type Post = {
  slug: string
  title: string
  excerpt: string
  coverImage: string
}

export const metadata: Metadata = {
  renderStrategy: 'isr',
  revalidate: 120,
}

export async function loader({ params }: LoaderContext): Promise<Post> {
  return fetchPostBySlug(String(params.slug))
}

export default function BlogPostPage() {
  const post = useLoaderData<Post>()
  const canonicalUrl = `https://acme.example.com/blog/${post.slug}`

  return (
    <article>
      <Head
        title={`${post.title} | Acme Blog`}
        description={post.excerpt}
        canonical={canonicalUrl}
        url={canonicalUrl}
        ogTitle={post.title}
        ogDescription={post.excerpt}
        ogImage={post.coverImage}
        ogType="article"
        twitterCard="summary_large_image"
      />
      <h1>{post.title}</h1>
      <p>{post.excerpt}</p>
    </article>
  )
}
```

`<Head />` validates `canonical`, `url`, `ogImage`, and `ogVideo` URLs before rendering, dropping unsafe schemes such as `javascript:`, `data:`, or `vbscript:`. You can also pass extra `<link>` or `<meta>` elements as `children` inside `<Head>...</Head>`.

If you only need to update the document title or meta tags imperatively in a client component and restore the previous title when it unmounts, use `useHead()` from `@dex/router/client`.

## Google Fonts (`config/core/server.ts`)

Configure web fonts once in `config/core/server.ts` so Dex injects Google Fonts `<link rel="preconnect">` hints, stylesheet links, and CSS variables directly into the initial HTML `<head>`:

```ts
// config/core/server.ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  port: 7990,
  fonts: {
    sans: {
      family: 'Inter',
      variable: '--font-sans',
      weights: '100..900',
      display: 'swap',
      provider: 'google',
    },
    mono: {
      family: 'JetBrains Mono',
      variable: '--font-mono',
      weights: '400;600',
      display: 'swap',
      provider: 'google',
    },
  },
})
```

You can also pass a shorthand string such as `fonts: { sans: 'Inter' }`, which defaults to `--font-sans`, weights `'100..900'`, `display: 'swap'`, and `provider: 'google'`. Dex generates `:root` variables and `.font-<key>` utility classes (such as `.font-sans` and `.font-mono`) in `<head>` so typography renders consistently without layout shift.

## Choosing `ssg`, `ssr`, or `isr` for Search Engines

With the default `'spa'` strategy, the server sends a minimal HTML shell containing `<div id="root"></div>` and relies on browser JavaScript to render content. While modern search crawlers can execute JavaScript, social media scrapers, link previews, and many indexing pipelines only inspect the initial HTTP response.

To make sure every crawler receives complete HTML and page-specific `<head>` tags in the first response:

- Use **`ssg`** for static marketing pages, pricing pages, and documentation that can be pre-rendered during `dex build`.
- Use **`isr`** for dynamic or CMS-driven pages (`[slug]`, blog posts, product listings) where cached HTML should refresh automatically every `revalidate` seconds.
- Use **`ssr`** when the page content or metadata must be generated fresh on every request.

You can set one of these globally in `config/core/index.ts`, or keep the app default and set `renderStrategy` inside `export const metadata` on public-facing pages.

## Next

- [Rendering](../rendering/): Full examples for `ssg`, `ssr`, `isr`, `ppr`, and `loader()`.
- [Layouts](../routing/layouts): Sharing global navigation and head configuration across routes.
