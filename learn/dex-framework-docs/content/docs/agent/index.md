---
title: "Agent"
description: "Quick orientation, key paths, and standard commands for coding agents working with Dex."
---

# Dex for Agents

This section gives coding agents a concise map of where files live, which commands to run, and where to inspect runtime state inside a Dex project or the Dex framework repository.

## Project and Repository Paths

In an application created with Dex, start by checking these directories:

- `config/core/`: Router, server, API, build, and plugin settings
- `config/adapters/` and `config/deploy/`: Opt-in infrastructure and deployment overrides
- `web/pages/` and `web/layouts/`: File-based pages, server loaders, and layouts
- `routes/api/`: Backend API route modules
- `lib/api.ts`: Application typed API client
- `packages/`: Workspace packages owned directly by the repository
- `logs/dex.log`: Structured server, console, and request logs

When working inside the Dex framework source repository itself:

- Framework packages: `framework/packages/*`
- Templates: `templates/` (`spa`, `ssg`, `fullstack-typed-api`, `with-auth`, `with-database`, `with-validation`, `docker`)
- Go CLI source: `cli/`
- Narrative guides: [`../cli/`](../cli/), [`../routing/`](../routing/), [`../rendering/`](../rendering/), [`../apis/`](../apis/), [`../developer-experience/`](../developer-experience/), [`../apis/typed-client`](../apis/typed-client)

## Standard Commands

Start local development with watchers:

```bash
dex start
```

Build and run the compiled production server:

```bash
dex build
dex start -p
```

Run a compiled starter build directly in API-only mode:

```bash
cd build
DEX_API_ONLY=1 PORT=7990 ./server
```

Read version-matched documentation from the terminal without leaving the repo:

```bash
dex saviour --helpme
dex saviour router
```

## Working Rules of Thumb

1. Read `config/core/` before assuming paths or ports.
2. Inspect `logs/dex.log` to see what actually happened during a request or build failure.
3. Add custom integrations as packages following the existing adapter pattern instead of editing generated files under `.dex/generated/`.

## Agent References

- [CLI Reference](./cli): Commands and binary distribution
- [Router Reference](./router): File routing, generated manifests, and hooks
- [Server Reference](./server): Server middleware, rendering fallback, and logging
- [Dev Reference](./dev): Watchers, build stages, and `spawnGroup`
- [Pie Reference](./pie): Typed API client and OpenAPI generation
- [Built for Agents](../foreword/built-for-agents): Design principles behind Dex's agent workflow
