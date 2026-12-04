# Deployment (`dex deploy` & `config/deploy/`)

Configure deploy targets in `config/deploy/index.ts` or run `dex deploy <provider>` directly.

## Supported Providers

| Command | Output / Target |
|---|---|
| `dex deploy vercel [--dry-run] [--prod]` | Build Output API v3 (`.vercel/output/`) + optional `vercel deploy --prebuilt` |
| `dex deploy netlify [--dry-run]` | Prepares Netlify build config (`netlify deploy --dir=build`) |
| `dex deploy cloudflare [--dry-run]` | Prepares Cloudflare Wrangler config (`wrangler deploy`) |
| `dex deploy railway [--dry-run]` | Prepares Railway config (`railway up`) |
| `dex deploy render [--dry-run]` | Prepares Render Blueprint (`render blueprint apply`) |
| `dex deploy docker [--dry-run]` | Prepares multi-stage Dockerfile / Compose (`docker compose up --build -d`) |

## `config/deploy/index.ts`

```ts
import { defineDeployConfig } from '@dex/core'

export default defineDeployConfig({
  vercel: true,
  docker: true,
})
```

Run `dex construct` to scaffold typed provider override stubs for enabled targets in `config/deploy/`, and `dex build` before deploying standalone binaries (`build/server`).
