---
title: "Custom Structure"
description: "Configure custom directories for pages, layouts, and generated route files."
---

# Custom Project Structure

By default, Dex looks for your frontend files inside `web/`:

```text
web/
├── pages/
├── layouts/
└── public/
```

If your project follows a different convention, such as keeping application code under `src/`, you do not have to fight the layout. You can point Dex to the directories you prefer.

## Updating Router Configuration

Open `config/core/router.ts` (or `dex.config.ts` if your project uses a single root config file) and update the directory paths:

```ts
import { defineRouterConfig } from '@dex/core'

export default defineRouterConfig({
  pagesDir: 'src/routes',
  layoutsDir: 'src/layouts',
  outRoutesTs: 'src/.generated/routes.ts',
  outRoutesJson: 'src/.generated/manifest.json',
  outLayoutsTs: 'src/.generated/layouts.ts',
})
```

All relative paths in your configuration resolve from the project root. With the settings above, your frontend directory looks like this:

```text
src/
├── routes/                  # Page components
├── layouts/                 # Shared layouts
└── .generated/              # Generated route manifests
```

Restart `dex start` after changing directory paths so the file watcher picks up the new locations.

## Overriding Paths from the Command Line

When you run the router generator directly to test a directory or script a custom workflow, CLI flags take precedence over your config file:

```bash
bunx dex-router generate --pagesDir src/views --layoutsDir src/layouts
```

You can also run it in watch mode with the same flags:

```bash
bunx dex-router watch --pagesDir src/views
```

## Programmatic Route Generation

If you are wiring up a custom build or tooling script, you can call `generateFsRoutes` from `@dex/router` directly:

```ts
import { generateFsRoutes } from '@dex/router'

await generateFsRoutes({
  pagesDir: 'app/routes',
  outTs: 'app/.generated/routes.ts',
  outJson: 'app/.generated/manifest.json',
})
```

## See Also

- [Configuration](../core-concepts/configuration): How `config/core/` organizes project settings.
- [CLI Flags](../reference/cli-flags): All `dex-router` flags and precedence rules.
- [Recipes Index](./index): Browse the rest of the recipes.
