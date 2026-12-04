---
title: "Layouts"
description: "Compose global and named layouts, pass context with Outlet, and manage per-page head metadata."
---

# Layouts

Layouts let you share persistent navigation, sidebars, and page shells across routes without remounting shared UI during navigation.

## Global Layout

Create `web/layouts/global.tsx` to wrap every page in your application:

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

Add extra layout files in `web/layouts/` for specific sections of your app, such as `web/layouts/dashboard.tsx`:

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

You can also choose a layout dynamically with a function:

```tsx
export const layout: LayoutSelector = () =>
  isAdminMode() ? 'admin' : 'dashboard'
```

## Passing Context with `<Outlet />`

If your layout uses `<Outlet context={...} />`, child components can read that value with `useOutletContext()`:

```tsx
import { Outlet, useOutletContext } from '@dex/router/client'

export function UserPanel() {
  const { workspaceName } = useOutletContext<{ workspaceName: string }>()
  return <span>{workspaceName}</span>
}
```

## Page Metadata and `<Head />`

Set static metadata with `export const metadata`, or render `<Head />` directly inside a page or layout to hoist `<title>`, `<meta>`, and `<link rel="canonical">` tags with React 19:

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

For imperative client updates that clean up on unmount, use `useHead()`:

```tsx
import { useHead } from '@dex/router/client'

export default function LiveCounterPage({ count }: { count: number }) {
  useHead({ title: `(${count}) Notifications` })
  return <div>{count} unread notifications</div>
}
```

## Next

Continue to [Client Navigation](./client-navigation) to learn about `<Link />`, hooks, loaders, and error boundaries.
