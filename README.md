# Dex

Dex is a composable, Bun-first full-stack framework powered by a **Native Go CLI (`dex`)** (<8 MB binary, <5ms startup), file-based React routing, Elysia server primitives, SSG prerendering, and a typed OpenAPI route-tree HTTP client.

## Packages & Components

- **Native Go CLI (`cli/`)**: Fast, zero-dependency Go binary (~6.2 MB, <5ms startup) for scaffolding, `dex construct` configuration reconciliation, package-only `dex sync` with SHA-256 local-customization protection, `dex deploy`, template diffing/caching, CLI self-management (`dex self <update|list|use|prune>`), builds, server execution, and OpenAPI codegen.
- **`@dex/core`**: Opt-in framework kernel (`defineConfig`, `DexPlugin` lifecycle hooks, `runDev`, `runBuild`, `mountApp`, `createDevServer`, `createProdServer`) that replaces userland `core/`.
- **`@dex/router`**: File-based React router, route/layout generator (`importPage: () => import(...)`), O(1) static/prefix route index, concurrent transitions, intent prefetching, subdomain mounting, `ClientOnly`, and `RouterErrorBoundary`.
- **`@dex/server`**: Elysia helpers for path-safe static assets (`/assets/*`), SSG-aware SPA fallback, canonical subdomain redirects, Google variable fonts injection, `<head>` metadata injection, dev live reload (`/__dev/reload`), and env/port utilities.
- **`@dex/dev`**: Parallel dev supervisor (`dexDev`, `--no-watch`), production build pipeline (`dexBuild`, `dexPrerender`) with ESM code splitting, `?v=<hash>` cache busting, standalone Bun server compilation, and **Vercel Build Output API v3** / provider deploy adapters.
- **`@dex/pie`**: Framework-agnostic typed route-tree HTTP client and JSON/YAML OpenAPI code generator with lifecycle hooks and idempotent retry safety.
- **`@dex/validation`**: Zero-dependency Standard Schema v1 & Zod-compatible validation (`v.*`, Elysia `dexValidate`, React `useValidatedParams`/`useValidatedQuery`).
- **`@dex/cli`**: TypeScript/Bun CLI package (`framework/packages/cli`) retained as a composable workspace package alongside the native Go CLI.

## Feature Highlights

- **Config-as-Composition (`config/`)**: Compose only the packages, adapters, and deploy targets you need in `config/core/{index,router,server,api,build}.ts`, `config/adapters/index.ts`, and `config/deploy/index.ts`, and run `dex construct` to reconcile core packages, adapter and deploy stubs, and dependencies without overwriting existing code. Generated files live in `.dex/generated/` (no userland `core/` folder).
- **ESM Code Splitting & Cache Busting**: Production builds compile into `build/assets/client.js` and `build/assets/chunks/[name]-[hash].js`, with automatic `?v=<hash>` query strings and `/__dev/reload` stripped from production HTML.
- **Auto-Generated HTML Shell & SSG Prerendering**: Dex generates the base HTML shell automatically (no `web/public/index.html` boilerplate required). Keep `web/public/` strictly for static assets served at root paths (such as `/favicon.ico` and `/images/logo.png`), and place `<title>`, `<meta>`, `<link>`, and `<script>` tags in `web/layouts/global.tsx` and page `metadata`. Static routes resolving to `'ssg'` render into `build/__ssg/` and `build/<route>/index.html` wrapped in `<RouterContext.Provider>`, with page `metadata` (title, description, Open Graph, Twitter cards) and Google Fonts injected into `<head>`. *(Note: `'spa'` and `'ssg'` are implemented; `'ssr'`, `'ppr'`, and `'isr'` are planned.)*
- **Vercel Build Output API v3 & Docker**: `dex deploy vercel` emits `.vercel/output/` (verified by an automated contract test suite in CI); `dex deploy docker` / `templates/docker` ships a multi-stage Dex-CLI Dockerfile.
- **Subdomain Mounting & Google Variable Fonts**: Map subdomains and variable fonts in `config/core/server.ts` for canonical `308` redirects and Tailwind v4 `@theme` CSS variables.
- **Typed OpenAPI Client (`@dex/pie`)**: Generate TypeScript DTOs and navigable route trees (`.dex/generated/api.ts`) from JSON or YAML OpenAPI 3.x specs.

## Install `dex`

### Linux / macOS

```bash
curl -fsSL https://framework.dexx.systems/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://framework.dexx.systems/install.ps1 | iex
```

The installer stores versioned binaries in `~/.dex/versions/<version>/dex` and links the active binary at `~/.dex/bin/dex`.

Pin a specific version or custom directory:

```bash
DEX_VERSION=v0.5.0 curl -fsSL https://framework.dexx.systems/install.sh | bash
DEX_HOME=/opt/dex curl -fsSL https://framework.dexx.systems/install.sh | sudo bash
```

## Quick Start

```bash
# Scaffold a new Dex app
dex scaffold my-app

# Enter the project directory
cd my-app

# Start the development server
dex start
```

Build and run the **Standalone Bun server executable (`build/server`)**:

```bash
dex build
dex start -p
```

## CLI Commands

### Project

| Command | Description |
|---------|-------------|
| `dex scaffold <dir>` | Scaffold a new Dex project from release templates and packages |
| `dex construct [--dry-run] [--no-install]` | Reconcile all of `config/` (core packages, adapters, deploy stubs, and dependencies) |
| `dex sync [--dry-run]` | Upgrade framework packages with SHA-256 local-customization protection |
| `dex template <list\|cache\|diff>` | List official/cached templates, manage cache, or inspect template diffs |

### Development & Shipping

| Command | Description |
|---------|-------------|
| `dex start [-p]` | Run dev server (`dex start`) or compiled production server (`dex start -p`) |
| `dex build` | Run production build into `build/` |
| `dex deploy <target>` | Prepare or run deployment for a hosting provider or Docker |

### Data & Codegen

| Command | Description |
|---------|-------------|
| `dex db <generate\|migrate\|push\|studio>` | Run Drizzle database schema and migration workflows |
| `dex pie generate [spec]` | Generate typed `@dex/pie` route tree from a JSON or YAML OpenAPI spec |

### Version Control

| Command | Description |
|---------|-------------|
| `dex tag <patch\|minor\|major>` | Bump and push SemVer git release tags |

### CLI & Docs

| Command | Description |
|---------|-------------|
| `dex self update [version] [--force]` | Install or update to the latest (or specified) CLI release |
| `dex self list` | List locally installed CLI versions under `~/.dex/versions/` |
| `dex self use <version>` | Switch active CLI version symlink |
| `dex self prune` | Remove inactive cached CLI versions |
| `dex saviour [topic]` | Browse version-matched Dex documentation in the terminal |
| `dex -v` / `dex --version [-f]` | Show CLI version (or template version with `-f`) |

## Repo Layout

- `cli/` - Native Go CLI (`cmd/dex`, `internal/{core,pie,runner,saviour,scaffold,version}`)
- `framework/packages/` - Composable framework packages (`shared`, `core`, `router`, `server`, `dev`, `pie`, `validation`, and adapters)
- `templates/` - Curated starter templates (`config/`, `routes/api/`, `web/`)
- `learn/dex-framework-docs/` - Fumadocs documentation web app
- `scripts/` - Release tooling (including `generate-template-diff.ts`)

## Development & Testing

Run the framework TypeScript tests and typechecks:

```bash
cd framework
bun install
bun test
bun run typecheck
```

Run the Go CLI tests and vet checks:

```bash
cd cli
go vet ./...
go test ./...
```

## Release Assets

- `dex-linux-x64`
- `dex-linux-arm64`
- `dex-darwin-x64`
- `dex-darwin-arm64`
- `dex-windows-x64.exe`
- `dex-template-spa.tgz`
- `dex-diff-<tag>.json`
- `dex-package-router.tgz`
- `dex-package-server.tgz`
- `dex-package-dev.tgz`
- `dex-package-pie.tgz`
- `SHA256SUMS`
