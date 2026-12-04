# Configuration (`@dex/core`)

Dex supports split configuration under `config/core/` (recommended) or a single `dex.config.ts`.

## Split Config (`config/core/`)

```text
config/core/
├── index.ts     # defineConfig({ router, server, api, build, plugins })
├── router.ts    # defineRouterConfig({ pagesDir, layoutsDir, outRoutesTs })
├── server.ts    # defineServerConfig({ port, subdomains, fonts, csrf, compression, logging })
├── api.ts       # defineApiConfig({ spec, url, outTs, prefix })
└── build.ts     # defineBuildConfig({ renderStrategy, outDir, minify, splitting })
```

Example `config/core/server.ts`:

```ts
import { defineServerConfig } from '@dex/core'

export default defineServerConfig({
  port: 7990,
  compression: true,
  csrf: true,
  logging: { level: 'info', file: true },
})
```

## Adapters & Deploy Configs

- `config/adapters/index.ts` (`defineAdaptersConfig`): enables `db`, `auth`, `storage`, `mail`, `cache`, `queue`.
- `config/deploy/index.ts` (`defineDeployConfig`): configures `vercel`, `docker`, `cloudflare`, `netlify`, `railway`, `render`.

Run `dex install` after editing `config/core/` and `dex construct` after editing `config/adapters/` or `config/deploy/`.
