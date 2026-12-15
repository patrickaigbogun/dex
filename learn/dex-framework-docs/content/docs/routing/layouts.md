---
title: "Layouts"
description: "Compose global and named layouts, pass context with Outlet, and manage per-page head metadata."
---

# Layouts

Layouts let you wrap routes with shared headers, sidebars, and page shells. Because the layout stays mounted as the user moves between pages, shared UI and local state do not reset on every click.

## Global Layout

Dex generates the base HTML shell automatically, so no `web/public/index.html` boilerplate is required. Keep `web/public/` strictly for static files served at root paths (such as `/favicon.ico` and `/images/logo.png`), and create `web/layouts/global.tsx` to wrap every page and hold shared `<title>`, `<meta>`, `<link>`, and `<script>` tags:

```tsx
// web/layouts/global.tsx
import type { PropsWithChildren } from 'react'
import { Link } from '@dex/router/client'

export default function GlobalLayout({ children }: PropsWithChildren) {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b px-6 py-4 flex gap-4">
        <Link to="/" activeClassName="font-semibold">Home</Link>
        <Link to="/about" activeClassName="font-semibold">About</Link>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t px-6 py-4 text-sm opacity-70">
        © 2026 My App
      </footer>
    </div>
  )
}
```

## Named Layouts

When one part of your application needs a different shell, add a named layout file under `web/layouts/`, such as `web/layouts/dashboard.tsx`:

```tsx
// web/layouts/dashboard.tsx
import type { PropsWithChildren } from 'react'
import { Link } from '@dex/router/client'

export default function DashboardLayout({ children }: PropsWithChildren) {
  return (
    <div className="grid grid-cols-[240px_1fr] min-h-screen">
      <aside className="border-r p-4 space-y-2">
        <Link to="/dashboard" className="block">Overview</Link>
        <Link to="/dashboard/settings" className="block">Settings</Link>
      </aside>
      <section className="p-6">{children}</section>
    </div>
  )
}
```

Select a named layout from any page using the `layout` export:

```tsx
// web/pages/dashboard/settings.tsx
import type { LayoutSelector } from '@dex/router'

export const layout: LayoutSelector = 'dashboard'

export default function SettingsPage() {
  return <h1>Account Settings</h1>
}
```

If the layout depends on runtime state, `layout` can also be a function:

```tsx
export const layout: LayoutSelector = () =>
  isAdminMode() ? 'admin' : 'dashboard'
```

## Passing Context with `<Outlet />`

When a layout renders `<Outlet context={...} />`, child components inside the active page can read that context using `useOutletContext()`:

```tsx
import { Outlet, useOutletContext } from '@dex/router/client'

export function UserPanel() {
  const { workspaceName } = useOutletContext<{ workspaceName: string }>()
  return <span>{workspaceName}</span>
}
```

## Page Metadata and `<Head />`

You can define static page metadata with `export const metadata`, or render `<Head />` directly inside a page or layout to set `<title>`, `<meta>`, and `<link rel="canonical">` tags for that route:

```tsx
import { Head } from '@dex/router/client'

export default function DocsPage() {
  return (
    <main>
      <Head
        title="Documentation"
        description="Guides and API references."
        ogType="article"
      />
      <h1>Documentation</h1>
    </main>
  )
}
```

For imperative updates in client components that should revert when the component unmounts, use `useHead()`:

```tsx
import { useHead } from '@dex/router/client'

export default function LiveCounterPage({ count }: { count: number }) {
  useHead({ title: `(${count}) Notifications` })
  return <div>{count} unread notifications</div>
}
```

## Next

Continue to [Client Navigation](./client-navigation) to read about `<Link />`, navigation hooks, `useLoaderData()`, and error boundaries.
