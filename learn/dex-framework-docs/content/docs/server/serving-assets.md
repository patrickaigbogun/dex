---
title: "Serving Assets"
description: "Serve static files and code-split client bundles under /assets/* with environment-aware cache headers."
---

# Serving Assets

Dex serves static files and code-split client chunks from your assets directory under the `/assets/*` URL prefix.

## Asset Helper

Mount `dexAssetsRoute()` from `@dex/server` on your server to handle `/assets/*` requests:

```ts
import { dexAssetsRoute } from '@dex/server'

app.use(
  dexAssetsRoute({
    assetsDir: 'web/public/assets', // 'build/assets' in production
  })
)
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `assetsDir` | `string` | *(required)* | Directory on disk containing the static assets to serve. |
| `cacheControlProd` | `string` | `'public, max-age=31536000, immutable'` | Value of the `Cache-Control` header sent when `NODE_ENV === 'production'`. |
| `cacheControlDev` | `string` | `'no-store'` | Value of the `Cache-Control` header sent in development. |

## Path Routing and Traversal Protection

`dexAssetsRoute` maps every request under `/assets/*` directly to your assets directory:

- `/assets/client.js` resolves to `<assetsDir>/client.js`.
- Code-split chunks such as `/assets/chunks/about-a1b2c3d4.js` resolve to `<assetsDir>/chunks/about-a1b2c3d4.js`.
- Nested assets such as `/assets/icons/logo.png` resolve to `<assetsDir>/icons/logo.png`.
- Malformed percent-encodings, null bytes (`\0`), backslashes (`\`), `..` segments, and resolved paths that escape `assetsDir` are rejected with HTTP `400 Bad asset path`.

## Directory Structure

### Development

In development, `dexDev` writes client bundles into `web/public/assets`:

```text
web/public/
└─ assets/
   ├─ client.js
   ├─ chunks/
   └─ styles.css
```

These files are served at `http://localhost:7990/assets/client.js`.

### Production

During a production build (`dexBuild`), assets and content-hashed chunks are placed inside `build/assets`:

```text
build/
├─ assets/
│  ├─ client.js
│  ├─ chunks/
│  │  └─ [name]-[hash].js
│  └─ styles.css
├─ __ssg/
├─ index.html
└─ server
```

## Cache Headers

| Environment | Default `Cache-Control` |
|---|---|
| Development (`NODE_ENV !== 'production'`) | `no-store` |
| Production (`NODE_ENV === 'production'`) | `public, max-age=31536000, immutable` |

Because `dexBuild` stamps 8-character SHA-256 content hashes (`?v=<hash>`) onto `/assets/client.js` and `/assets/styles.css` in every HTML file, and hashes client chunk filenames, long-lived immutable caching in production stays safe across deployments. You can override either header with `cacheControlDev` and `cacheControlProd`.

## See Also

- [Server Exports](../reference/server-exports): Server helpers API reference.
- [Production Build](../deployment/production-build): What `dex build` produces.
- [Production Server](./production): Running the compiled server.
