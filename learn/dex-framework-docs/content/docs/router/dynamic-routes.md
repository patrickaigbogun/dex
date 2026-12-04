---
title: "Dynamic Routes"
description: "Capture single URL parameters and catch-all path segments in Dex pages and server loaders."
---

# Dynamic Routes

Use bracket syntax in filenames or folders under `web/pages/` to match dynamic URL segments.

## Single Dynamic Segment

Create `web/pages/users/[id].tsx` to match `/users/:id`:

```tsx
// web/pages/users/[id].tsx
import { useParams } from '@dex/router/client'

export default function UserProfile() {
  const { id } = useParams<{ id: string }>()

  return <h1>User ID: {id}</h1>
}
```

| Request URL | `useParams()` Value |
|---|---|
| `/users/123` | `{ id: '123' }` |
| `/users/jane.doe` | `{ id: 'jane.doe' }` |
| `/users/hello%20world` | `{ id: 'hello world' }` |

Percent-encoded URL segments are automatically decoded.

## Nested Dynamic Segments

You can combine static and dynamic segments in folders:

```text
web/pages/orgs/[orgId]/projects/[projectId].tsx
```

Matches `/orgs/acme/projects/web` with:

```ts
const { orgId, projectId } = useParams<{ orgId: string; projectId: string }>()
```

## Catch-All Routes

Use `[...param]` to match one or more remaining path segments as an array of strings:

```tsx
// web/pages/docs/[...slug].tsx
import { useParams } from '@dex/router/client'

export default function DocsCatchAll() {
  const { slug } = useParams<{ slug: string[] }>()

  return <p>Path segments: {slug.join(' / ')}</p>
}
```

| Request URL | `useParams()` Value |
|---|---|
| `/docs/intro` | `{ slug: ['intro'] }` |
| `/docs/adapters/database` | `{ slug: ['adapters', 'database'] }` |

## Using Params in Server Loaders

Dynamic parameters are also passed to `loader({ params })` on the server:

```tsx
import type { LoaderContext } from '@dex/router'
import { useLoaderData } from '@dex/router/client'

export async function loader({ params }: LoaderContext) {
  return { userId: params.id }
}

export default function UserPage() {
  const { userId } = useLoaderData<{ userId: string }>()
  return <h1>User {userId}</h1>
}
```

## Route Precedence

Static routes always take priority over dynamic `[param]` routes, which take priority over catch-all `[...slug]` routes. For example, `/users/new` matches `web/pages/users/new.tsx` before `web/pages/users/[id].tsx`.

## Next

Learn how to link between routes, prefetch data, and handle navigation state in [Client Navigation](./client-navigation).
