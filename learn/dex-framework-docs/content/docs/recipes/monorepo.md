---
title: "Monorepo"
description: "Set up a Dex application inside a workspace alongside shared packages."
---

# Monorepo Setup

Many teams keep their web application in the same repository as shared types, UI components, or backend packages. Dex fits into a workspace layout without extra ceremony: you give the Dex app its own directory under `packages/` or `apps/`, wire up your workspace scripts at the root, and import shared code just like any other package.

## Workspace Layout

A typical monorepo places the Dex app in `packages/web` next to shared libraries:

```text
my-monorepo/
├── packages/
│   ├── web/                 # Dex application
│   │   ├── config/
│   │   │   └── core/
│   │   │       └── router.ts
│   │   ├── web/
│   │   │   ├── pages/
│   │   │   └── layouts/
│   │   └── package.json
│   └── shared/              # Shared types, helpers, or UI
│       ├── src/
│       └── package.json
├── package.json
└── tsconfig.json
```

## Router Configuration

Inside `packages/web/config/core/router.ts`, paths are resolved relative to the Dex project root (`packages/web`). The default settings already work out of the box, and you can adjust them if you organize files differently:

```ts
import { defineRouterConfig } from '@dex/core'

export default defineRouterConfig({
  pagesDir: 'web/pages',
  layoutsDir: 'web/layouts',
  outRoutesTs: '.dex/generated/routes.ts',
  outRoutesJson: '.dex/generated/manifest.json',
  outLayoutsTs: '.dex/generated/layouts.ts',
})
```

If your project uses a single `dex.config.ts` at the app root instead of `config/core/`, the same fields apply there too.

## Root Workspace Scripts

From the root `package.json`, declare your workspaces and forward `dev` and `build` commands to the Dex package:

```json
{
  "name": "my-monorepo",
  "private": true,
  "workspaces": [
    "packages/*"
  ],
  "scripts": {
    "dev": "bun --cwd packages/web run dev",
    "build": "bun --cwd packages/web run build"
  }
}
```

You can also run `dex start` or `dex build` directly inside `packages/web`.

## Importing Shared Packages

Once your workspace dependencies are linked with `bun install`, pages and API routes inside `packages/web` can import from your sibling packages directly:

```tsx
// packages/web/web/pages/index.tsx
import { shared } from '@my-org/shared'

export default function Home() {
  return <h1>{shared.title}</h1>
}
```

## See Also

- [Custom Structure](./custom-structure): Customize where pages, layouts, and generated files live.
- [Configuration](../core-concepts/configuration): Full overview of `config/core/`.
