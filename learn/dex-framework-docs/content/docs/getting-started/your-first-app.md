---
title: "Your First App"
description: "Step-by-step guide to creating a Dex app with pages, layouts, server loaders, and an API endpoint."
---

# Your First App

In this guide, you will scaffold a fresh Dex project, add a page with metadata, load data on the server, wrap your pages in a shared layout, and expose an API endpoint.

## 1. Scaffold the Project

Create a new workspace and move into it:

```bash
dex scaffold hello-dex
cd hello-dex
```

Start the local development server:

```bash
dex start
```

Open `http://localhost:7990` in your browser. As you edit pages, layouts, stylesheets, or configuration files, Dex updates your running application and reloads the browser automatically.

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
      <p>Welcome to my first Dex application.</p>
      <Link to="/" className="underline">
        Back home
      </Link>
    </main>
  )
}
```

Visit `http://localhost:7990/about` in your browser to see your new page.

## 3. Load Data on the Server

When a page needs data before it renders, export a `loader` function alongside your component. Dex runs `loader` on the server and makes the returned JSON available inside your component through `useLoaderData()`:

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

Server-only code inside `loader` is automatically excluded from browser bundles, while `useLoaderData()` continues to work across both initial server renders and client-side navigation.

## 4. Add a Shared Layout

Place a global layout at `web/layouts/global.tsx` to wrap every page in your application:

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

Add a route module under `routes/api/` and mount it in `routes/api/index.ts`. First, create `routes/api/hello.ts`:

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

Next, mount it inside `routes/api/index.ts`:

```ts
import { Elysia } from 'elysia'
import { helloRoutes } from './hello'

export const apiRoutes = () =>
  new Elysia({ prefix: '/v1' }).use(helloRoutes)
```

Test the endpoint in your browser or with `curl` at `http://localhost:7990/api/v1/hello/dex`.

## 6. Build for Production

When you are ready to run the compiled application, build it and start in production mode:

```bash
dex build
dex start -p
```

## Next

Continue to [How Dex Works](./how-dex-works) to see how configuration, routes, rendering modes, and builds fit together across a project.
