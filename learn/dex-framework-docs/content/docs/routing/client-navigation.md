---
title: "Client Navigation"
description: "Navigate with Link and Redirect, read loader data, inspect router hooks, and handle client-only UI."
---

# Client Navigation

Import navigation components and hooks from `@dex/router/client` to move between pages without triggering full-page browser reloads.

## `<Link />`

`<Link />` renders a standard `<a>` element that handles in-app transitions, active link styling, URL validation, and prefetching:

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

- `to` or `href`: Destination path or external URL.
- `prefetch`: `'intent'` by default, which prefetches on hover or focus. You can also pass `'render'` to prefetch on mount, or `'none'` / `false` to disable it. Browser Data Saver preferences are respected automatically.
- `replace`: Replaces the current browser history entry instead of pushing a new one.
- `activeClassName`: Added automatically when the link matches the current route, alongside `aria-current="page"`.
- `exact`: Defaults to `true`. Set `exact={false}` to keep a parent navigation link active on nested routes such as `/blog/my-post`.

## Programmatic Navigation and `<Redirect />`

Use `useNavigate()` when you need to navigate from an event handler, or `<Redirect />` when a component should redirect declaratively:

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

Pass `{ scroll: false }` to `navigate()` when you want to keep the current scroll position across a transition.

## Reading Route Data with `useLoaderData()`

When a page exports a `loader()`, call `useLoaderData()` inside your component. It works the same way whether the page was server-rendered, streamed with PPR, or visited through client navigation:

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
| `useIsNavigating()` | `boolean` | Show a subtle progress bar during transitions |
| `useNavigate()` | `(to, options?) => void` | Navigate imperatively |
| `usePrefetch()` | `(to) => Promise<void>` | Warm a route before the user clicks |

## Client-Only Components

Wrap browser-only widgets, such as charts or canvas editors that rely on `window` or `localStorage`, in `<ClientOnly>` or `clientOnly()` so they only mount in the browser and never run during static pre-rendering or SSR:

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

## Subdomain Routing

When you pass a `subdomains` map such as `{ blog: '/blog' }` to `<FileRouter />`, requests on `blog.example.com` resolve against `web/pages/blog/` while keeping browser URLs and `<Link />` destinations clean, such as `/post-1` instead of `/blog/post-1`.

## Scroll Restoration and Error Handling

Dex scrolls to the top on navigation, scrolls smoothly to `#hash` targets, and restores scroll positions when visitors use the browser Back and Forward buttons. If a route or `loader()` throws an error, Dex catches it in an automatic error boundary and renders `web/error.tsx` if you have defined one. You can also add `web/loading.tsx` for pending transitions and `web/not-found.tsx` for unmatched routes.

## Next

Proceed to [Rendering](../rendering/) to choose rendering modes and server loaders, or explore [APIs](../apis/), [Logging](../logging/), and [Security](../security/).
