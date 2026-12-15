---
title: "Conventions"
description: "How Dex projects organize folders, reserved loading/error/not-found screens, and global or named layouts."
---

# Conventions

Dex relies on a small set of directory and file conventions so both humans and coding agents know where code lives without hunting through custom wiring. When you follow these locations, routing, layouts, API mounting, and fallback screens work automatically.

## Project Folder Layout

A standard Dex project keeps configuration, frontend code, backend endpoints, and runtime logs in distinct top-level directories:

```text
my-app/
├── config/
│   ├── core/            # Router, server, API, and build settings
│   ├── adapters/        # Optional database, auth, storage, mail, cache, queue
│   └── deploy/          # Optional hosting target configuration
├── web/
│   ├── pages/           # File-based React routes
│   ├── layouts/         # Global and named layout shells
│   ├── public/          # User static assets (favicon.ico, robots.txt, images)
│   ├── styles/          # Global stylesheets
│   ├── loading.tsx      # Optional loading fallback UI
│   ├── error.tsx        # Optional error boundary fallback UI
│   └── not-found.tsx    # Optional 404 screen
├── routes/
│   └── api/             # Backend API endpoints (mounted at /api)
├── lib/                 # Shared helpers and generated API client wrapper
└── logs/                # Rotating server log files (when file logging is enabled)
```

- **`config/`**: Holds typed configuration modules. `config/core/index.ts` composes `build`, `router`, `server`, and `api` settings. When you enable adapters or deployment targets, `config/adapters/index.ts` and `config/deploy/index.ts` sit alongside `config/core/`.
- **`web/pages/`**: Every `.tsx` or `.ts` file becomes a route based on its path. Files or folders prefixed with `_` (such as `web/pages/_components/`) are ignored by the router so you can co-locate route helpers and components.
- **`web/layouts/`**: Holds `global.tsx` and any named layout shells shared across groups of pages.
- **`web/public/`**: Holds static files served directly from the site root (such as `/favicon.ico`, `/robots.txt`, and `/images/logo.png`). Dex generates the HTML shell automatically, so no `web/public/index.html` boilerplate is required; `<title>`, `<meta>`, `<link>`, and `<script>` tags belong in `web/layouts/global.tsx` and page `metadata`.
- **`routes/api/`**: Backend endpoints defined in `routes/api/index.ts` (and modular files imported from it). Dex mounts this router under `/api` by default.
- **`logs/`**: Stores structured rotating logs such as `logs/dex.log` when `server.logging` is enabled in `config/core/server.ts`.

## Reserved UI Files

Dex checks the `web/` directory for three optional fallback components and wires them into the client router automatically. You do not need to import or register them manually.

### `web/loading.tsx`

Displayed while a lazy page or layout module is loading on initial mount or during route transitions. Dex delays showing the fallback by `150` milliseconds by default so fast transitions do not flash a spinner.

```tsx
// web/loading.tsx
export default function Loading() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center text-sm text-neutral-500">
      Loading page...
    </div>
  )
}
```

### `web/error.tsx`

Rendered inside the router error boundary when a route module fails to load, a `loader()` throws, or a component throws during rendering. Dex passes `{ error, reset }` props so you can surface a clear message and let the visitor retry.

```tsx
// web/error.tsx
type ErrorFallbackProps = {
  error: unknown
  reset?: () => void
}

export default function ErrorScreen({ error, reset }: ErrorFallbackProps) {
  const message = error instanceof Error ? error.message : 'Something went wrong.'

  return (
    <main className="mx-auto max-w-lg p-8 space-y-4">
      <h1 className="text-xl font-semibold">Unable to load this page</h1>
      <p className="text-sm text-neutral-600">{message}</p>
      {reset ? (
        <button
          type="button"
          onClick={reset}
          className="rounded border px-4 py-2 text-sm font-medium"
        >
          Try again
        </button>
      ) : null}
    </main>
  )
}
```

### `web/not-found.tsx`

Rendered whenever no file in `web/pages/` matches the requested pathname.

```tsx
// web/not-found.tsx
import { Link } from '@dex/router/client'

export default function NotFound() {
  return (
    <main className="mx-auto max-w-lg p-8 space-y-4">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-sm text-neutral-600">
        The page you requested does not exist or has been moved.
      </p>
      <Link to="/" className="inline-block text-sm underline">
        Return home
      </Link>
    </main>
  )
}
```

## Layouts

Layouts wrap your pages with shared navigation, footers, or workspace chrome and remain mounted across route transitions.

### Global Layout (`web/layouts/global.tsx`)

If `web/layouts/global.tsx` exists, Dex wraps every route in your application with it automatically.

```tsx
// web/layouts/global.tsx
import type { PropsWithChildren } from 'react'
import { Link } from '@dex/router/client'

export default function GlobalLayout({ children }: PropsWithChildren) {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b px-6 py-4 flex gap-4">
        <Link to="/" activeClassName="font-semibold">Home</Link>
        <Link to="/pricing" activeClassName="font-semibold">Pricing</Link>
      </header>
      <main className="flex-1">{children}</main>
    </div>
  )
}
```

### Named Layouts (`web/layouts/*.tsx`)

Create additional layout files in `web/layouts/` for sections that need their own shell, such as `web/layouts/dashboard.tsx`:

```tsx
// web/layouts/dashboard.tsx
import type { PropsWithChildren } from 'react'
import { Link } from '@dex/router/client'

export default function DashboardLayout({ children }: PropsWithChildren) {
  return (
    <div className="grid min-h-screen grid-cols-[240px_1fr]">
      <aside className="border-r p-4 space-y-2">
        <Link to="/dashboard" className="block">Overview</Link>
        <Link to="/dashboard/billing" className="block">Billing</Link>
      </aside>
      <section className="p-6">{children}</section>
    </div>
  )
}
```

To apply a named layout to a page, export `layout` matching the layout filename (without extension):

```tsx
// web/pages/dashboard/billing.tsx
export const layout = 'dashboard'

export default function BillingPage() {
  return <h1>Billing</h1>
}
```

Files nested inside subdirectories under `web/layouts/` map to slash-separated names, so `web/layouts/admin/panel.tsx` is selected with `export const layout = 'admin/panel'`. When a page needs dynamic selection, `layout` can also be a function that returns the layout name.

## Next

- [Routing](../routing/): File-based page rules, dynamic parameters, and client navigation.
- [Rendering](../rendering/): Choosing between `spa`, `ssg`, `ssr`, `isr`, and `ppr`.
