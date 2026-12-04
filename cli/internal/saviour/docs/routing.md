# File-Based Routing (`@dex/router`)

Pages in `web/pages/` map directly to URL routes; layouts live in `web/layouts/`.

## File Conventions

| File | Route | Notes |
|---|---|---|
| `web/pages/index.tsx` | `/` | Root page |
| `web/pages/about.tsx` | `/about` | Static route |
| `web/pages/blog/[slug].tsx` | `/blog/:slug` | Dynamic param (`useParams()`) |
| `web/pages/docs/[...path].tsx` | `/docs/*` | Catch-all (`string[]`) |
| `web/pages/(auth)/login.tsx` | `/login` | Route group (stripped from URL) |

Precedence: static segments > `[param]` > `[...catchAll]`.

## Page Exports

```tsx
import { useLoaderData, useParams, Link, Head } from '@dex/router/client'

export const layout = 'global'
export const metadata = { title: 'Post', renderStrategy: 'ssr' }

export async function loader({ params, query, request, cookies }) {
  return { slug: params.slug }
}

export default function PostPage() {
  const data = useLoaderData<{ slug: string }>()
  return (
    <>
      <Head title={`Post: ${data.slug}`} />
      <h1>{data.slug}</h1>
      <Link to="/" prefetch="intent">Home</Link>
    </>
  )
}
```

- Server `loader` exports and server-only imports are automatically AST-stripped from browser bundles.
- `useLoaderData()` unwraps loader data consistently across SSR, ISR, PPR, and client navigation.
- Client helpers from `@dex/router/client`: `Link`, `useNavigate`, `useParams`, `useQuery`, `usePathname`, `useRouter`, `ClientOnly`, `RouterErrorBoundary`, `Head`, `useHead`.
