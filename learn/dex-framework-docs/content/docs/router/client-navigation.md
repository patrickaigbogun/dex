---
title: "Client Navigation"
description: "Navigate with Link and Redirect, read loader data, inspect router hooks, and handle client-only UI."
---

# Client Navigation

Import navigation components and hooks from `@dex/router/client` to move smoothly between routes without full-page reloads.

## `<Link />`

`<Link />` renders a standard `<a>` element that handles in-app navigation, active link styling, safe URL validation, and smart prefetching:

```tsx
import { Link } from '@dex/router/client'

export function Navbar() {
  return (
    <nav className="flex gap-4">
      <Link to="/" activeClassName="font-bold">
        Home
      </Link>
      <Link to="/blog" exact={false} activeClassName="font-bold">
        Blog
      </Link>
      <Link href="/pricing" prefetch="render">
        Pricing
      </Link>
      <Link to="/settings" prefetch="none" replace>
        Settings
      </Link>
    </nav>
  )
}
```

Key `<Link />` props:

- `to` or `href` — Destination path or external URL.
- `prefetch` — `'intent'` (default: prefetches on hover or focus), `'render'` (prefetches on mount), or `'none'` / `false`. Respects browser Data Saver preferences automatically.
- `replace` — Replaces the current browser history entry instead of pushing a new one.
- `activeClassName` — Added automatically when the link matches the current route (`aria-current="page"` is also set).
- `exact` — Defaults to `true`. Set `exact={false}` to keep a parent nav link active on child routes like `/blog/my-post`.

## Programmatic Navigation and `<Redirect />`

Use `useNavigate()` to navigate from event handlers, or `<Redirect />` for declarative redirects:

```tsx
import { Redirect, useNavigate } from '@dex/router/client'

export function LoginSuccess({ isNewUser }: { isNewUser: boolean }) {
  const navigate = useNavigate()

  if (isNewUser) {
    return <Redirect to="/onboarding" />
  }

  return (
    <button onClick={() => navigate('/dashboard', { replace: true })}>
      Continue to Dashboard
    </button>
  )
}
```

Pass `{ scroll: false }` to `navigate()` if you want to preserve the current scroll position across a route transition.

## Reading Route Data with `useLoaderData()`

When a page exports a `loader()`, call `useLoaderData()` inside your component. It works consistently whether the page was server-rendered, streamed with PPR, or navigated to on the client:

```tsx
import { useLoaderData } from '@dex/router/client'

export default function ProfilePage() {
  const user = useLoaderData<{ name: string; role: string }>()
  return (
    <div>
      <h1>{user.name}</h1>
      <p>{user.role}</p>
    </div>
  )
}
```

## Navigation Hooks

| Hook | Return Value | Use Case |
|---|---|---|
| `useParams<T>()` | Object of matched params | Read `[id]` or `[...slug]` values |
| `useQuery()` | `URLSearchParams` | Read `?tab=billing` query parameters |
| `useLocation()` | `{ pathname, search, hash }` | Inspect current URL parts |
| `useIsNavigating()` | `boolean` | Show a subtle progress bar during route transitions |
| `useNavigate()` | `(to, options?) => void` | Navigate imperatively |
| `usePrefetch()` | `(to) => Promise<void>` | Warm a route before the user clicks |

## Client-Only Components

Wrap browser-only widgets (such as charts or canvas editors that depend on `window` or `localStorage`) in `<ClientOnly>` or `clientOnly()` so they do not run during static pre-rendering or SSR:

```tsx
import { ClientOnly } from '@dex/router/client'

export default function AnalyticsPage() {
  return (
    <ClientOnly fallback={<div>Loading chart...</div>}>
      <BrowserChart />
    </ClientOnly>
  )
}
```

## Scroll Restoration and Error Handling

Dex automatically scrolls to the top on navigation, scrolls smoothly to `#hash` targets, and restores scroll positions when users click Back or Forward. If a route or data loader throws, Dex catches the error in an automatic boundary and renders `web/pages/_error.tsx` when present.

## Next

Proceed to [Server](../server/) to configure security, compression, structured logging, and production server behavior.
