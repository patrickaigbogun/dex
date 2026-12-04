---
title: "How Dex Works"
description: "Mental model for how Dex organizes routes, rendering strategies, configuration, adapters, and production builds."
---

# How Dex Works

Dex keeps every layer of your app explicit so you always know where behavior lives.

## 1. Configuration Lives in `config/`

Instead of burying settings across scattered dotfiles, Dex organizes project configuration into three directories:

- **`config/core/`** — Core framework behavior split into focused modules: `router.ts`, `server.ts`, `api.ts`, and `build.ts`, combined in `config/core/index.ts`.
- **`config/adapters/`** — Opt-in infrastructure adapters for `db`, `auth`, `storage`, `mail`, `cache`, and `queue`.
- **`config/deploy/`** — Opt-in deployment targets for `vercel`, `docker`, `cloudflare`, `netlify`, `railway`, and `render`.

When you enable an adapter or deploy target, running `dex construct` installs required dependencies, generates typed override files without touching your existing edits, and updates `.env.example`.

## 2. Pages Become Routes Automatically

Every `.tsx` file in `web/pages/` becomes a route. File paths map directly to URLs, `[param]` segments capture dynamic values, and `_`-prefixed files or folders are ignored so you can co-locate components and helpers right beside your pages.

## 3. Choose the Right Rendering Mode

Each app sets a default `renderStrategy` in `config/core/build.ts`, and any page can override it via `export const metadata`:

| Strategy | Behavior | Best For |
|---|---|---|
| `spa` | Renders on the client in the browser | Interactive dashboards and authenticated apps |
| `ssg` | Pre-renders HTML once during `dex build` | Marketing pages, docs, and static content |
| `ssr` | Renders on the server on every request | Personalized or real-time pages |
| `isr` | Serves cached HTML and refreshes in the background after `revalidate` seconds | High-traffic pages with periodic updates |
| `ppr` | Streams a static shell immediately and fills in dynamic Suspense regions on request | Fast initial shell with live personalized widgets |

## 4. Development vs Production

During development (`dex start`), Dex watches your pages, layouts, stylesheets, and client code, forwards browser console errors to your terminal, and reloads connected tabs over SSE.

When you run `dex build`, Dex compiles your frontend assets with content-hashed filenames, pre-renders static and PPR routes, and compiles your server and API into a self-contained `build/server` executable.

## Next

Move on to [Core Concepts](../core-concepts/) to dive deeper into routing, layouts, configuration, and builds.
