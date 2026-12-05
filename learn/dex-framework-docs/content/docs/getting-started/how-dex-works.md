---
title: "How Dex Works"
description: "Mental model for how Dex organizes routes, rendering strategies, configuration, adapters, and production builds."
---

# How Dex Works

Dex keeps each part of your application explicit so you never have to guess where a behavior is defined or how a request flows through your app.

## 1. Configuration Lives in `config/`

Instead of scattering settings across root dotfiles, Dex keeps project configuration in three clear directories:

- **`config/core/`**: Core application settings split into `router.ts`, `server.ts`, `api.ts`, and `build.ts`, then combined in `config/core/index.ts`.
- **`config/adapters/`**: Opt-in infrastructure configuration for `db`, `auth`, `storage`, `mail`, `cache`, and `queue`.
- **`config/deploy/`**: Opt-in deployment configuration for `vercel`, `docker`, `cloudflare`, `netlify`, `railway`, and `render`.

When you enable an adapter or deployment target, running `dex construct` installs the needed dependencies, generates typed override files without overwriting your existing edits, and updates `.env.example`.

## 2. Pages Become Routes Automatically

Every `.tsx` file inside `web/pages/` becomes a URL route. Folder nesting maps to path segments, `[param]` captures dynamic values, and any file or folder starting with `_` is ignored by the router so you can keep components and helpers right beside the pages that use them.

## 3. Choose the Right Rendering Mode

Your project sets a default `renderStrategy` in `config/core/build.ts`, and any page can override that default by exporting `metadata`:

| Strategy | Behavior | Best For |
|---|---|---|
| `spa` | Renders in the browser on the client | Interactive dashboards and authenticated apps |
| `ssg` | Pre-renders HTML once during `dex build` | Marketing pages, documentation, and static content |
| `ssr` | Renders on the server on every request | Personalized or real-time pages |
| `isr` | Serves cached HTML and refreshes in the background after `revalidate` seconds | High-traffic pages with periodic updates |
| `ppr` | Serves an immediate static shell and streams dynamic regions on request | Fast initial shell with live personalized widgets |

## 4. Development and Production

During development (`dex start`), Dex watches your pages, layouts, stylesheets, and config files, forwards browser console messages and errors to your terminal, and reloads open tabs automatically.

When you run `dex build`, Dex prepares cache-busted client assets, pre-renders static and `ppr` routes, and compiles your server and API endpoints into a standalone `build/server` executable.

## Next

Move on to [Core Concepts](../core-concepts/) to explore the philosophy behind Dex along with routing, layouts, configuration, and builds in more detail.
