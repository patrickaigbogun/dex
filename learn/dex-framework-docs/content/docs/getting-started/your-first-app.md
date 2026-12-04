---
title: "Your First App"
description: "Step-by-step tutorial to create a Dex app with pages, layouts, server loaders, and an API route."
---

# Your First App

In this guide, you will scaffold a Dex project, add a new page with a server data loader, create a shared layout, and add an API route.

## 1. Scaffold the Project

```bash
dex scaffold hello-dex
cd hello-dex
```

Start the development server:

```bash
dex start
```

Visit `http://localhost:7990`. Whenever you edit a page, layout, stylesheet, or config file, your browser reloads automatically.

## 2. Create a Page with Metadata

Create `web/pages/about.tsx`:

```tsx
import { Head, Link } from '@dex/router/client'

export default function AboutPage() {
  return (
    <main className="max-w-2xl mx-auto px-6 py-12 space-y-4">
      <Head
        title="About | Hello Dex"
        description="Learn more about our application."
      />
      <h1 className="text-3xl font-semibold">About</h1>
      <p>Built with React 19, Bun, and Dex.</p>
      <Link to="/" className="underline">
        Back home
      </Link>
    </main>
  )
}
```

Navigate to `http://localhost:7990/about` to see your new route.

## 3. Load Data on the Server

Export a `loader` function from any page to fetch data on the server, then read it in your component with `useLoaderData()`:

```tsx
// web/pages/posts/[slug].tsx
import type { LoaderContext, Metadata } from '@dex/router'
import { Head, useLoaderData } from '@dex/router/client'

export const metadata: Metadata = {
  renderStrategy: 'ssr',
}

export async function loader({ params }: LoaderContext) {
  return {
    slug: params.slug,
    loadedAt: new Date().toISOString(),
  }
}

export default function PostPage() {
  const data = useLoaderData<{ slug: string; loadedAt: string }>()

  return (
    <article className="max-w-2xl mx-auto px-6 py-12 space-y-2">
      <Head title={`Post: ${data.slug}`} />
      <h1 className="text-2xl font-semibold">{data.slug}</h1>
      <p className="text-sm opacity-70">Rendered at {data.loadedAt}</p>
    </article>
  )
}
```

Dex automatically removes server-only `loader` code from browser bundles while keeping `useLoaderData()` working seamlessly across server rendering and client-side navigation.

## 4. Add a Shared Layout

`web/layouts/global.tsx` wraps every page in your app:

```tsx
import type { PropsWithChildren } from 'react'
import { Link } from '@dex/router/client'

export default function GlobalLayout({ children }: PropsWithChildren) {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b px-6 py-4 flex gap-4">
        <Link to="/" className="font-medium">Home</Link>
        <Link to="/about">About</Link>
      </header>
      <div className="flex-1">{children}</div>
    </div>
  )
}
```

## 5. Add an API Endpoint

Add or edit a route module under `routes/api/` and mount it in `routes/api/index.ts`:

```ts
// routes/api/hello.ts
import { Elysia, t } from 'elysia'

export const helloRoutes = new Elysia({ prefix: '/hello' }).get(
  '/:name',
  ({ params }) => ({ message: `Hello, ${params.name}!` }),
  {
    params: t.Object({
      name: t.String(),
    }),
  }
)
```

Mount it in `routes/api/index.ts`:

```ts
import { Elysia } from 'elysia'
import { helloRoutes } from './hello'

export const apiRoutes = () =>
  new Elysia({ prefix: '/v1' }).use(helloRoutes)
```

Test it at `http://localhost:7990/api/v1/hello/dex`.

## 6. Build for Production

```bash
dex build
dex start -p
```

## Next

Continue to [How Dex Works](./how-dex-works) to see how Dex connects routing, rendering, and configuration.
