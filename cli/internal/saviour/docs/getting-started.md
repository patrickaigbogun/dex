# Getting Started

Dex is a Bun-first full-stack React + Elysia framework driven by a native Go CLI (`dex`).

## Quickstart

```bash
dex scaffold my-app
cd my-app
dex start
```

Open `http://localhost:7990`.

## Project Layout

```text
my-app/
├── config/
│   ├── core/          # Split framework config (index, router, server, api, build)
│   ├── adapters/      # Optional DB, auth, storage, mail, cache, queue adapters
│   └── deploy/        # Optional deploy target configs
├── web/
│   ├── pages/         # File-based React routes
│   ├── layouts/       # Named layouts (global.tsx, etc.)
│   ├── public/        # Static files (HTML shell is auto-generated)
│   └── styles/        # Tailwind CSS v4 entry (index.css)
├── routes/            # Elysia API routes
├── lib/               # Shared project modules (e.g. typed Pie API client)
└── .dex/generated/    # Auto-generated routes, layouts, and API client
```

## Core Workflow

1. Edit `config/core/`, `config/adapters/`, or `config/deploy/` and run `dex construct` to reconcile `@dex/*` packages, stubs, and starter files.
2. Add pages under `web/pages/` and API handlers under `routes/`.
3. Run `dex start` for dev live reload (`/__dev/reload`) and in-process bundling.
4. Run `dex build` to produce `build/server` (standalone Bun binary), `build/assets/`, and prerendered HTML.
5. Run `dex start -p` to test the compiled production binary locally.
