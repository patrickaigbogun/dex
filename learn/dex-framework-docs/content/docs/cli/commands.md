---
title: "Commands"
description: "Reference for all dex CLI commands including dev, build, construct, db, install, sync, deploy, pie, and saviour."
---

# CLI Commands

## Development and Production

### `dex start`

Start the development server and file watchers (`dex dev` is an alias):

```bash
dex start
dex start --no-watch   # Disable file watchers
```

### `dex build`

Build production client bundles, CSS, pre-rendered HTML/PPR shells, and the `build/server` executable:

```bash
dex build
```

### `dex start -p`

Run the compiled production server (`NODE_ENV=production`):

```bash
dex start -p
```

## Adapters, Packages, and Database

### `dex construct`

Read `config/adapters/index.ts` and `config/deploy/index.ts`, install required peer packages, scaffold typed config override files without overwriting existing edits, and update `.env.example`:

```bash
dex construct
dex construct --dry-run      # Preview files, env vars, and packages without changing disk
dex construct --no-install   # Scaffold config stubs without running bun add
```

### `dex db <subcommand>`

Run Drizzle Kit database workflows directly through the Dex CLI, forwarding any extra flags to `drizzle-kit`:

```bash
dex db generate   # Generate SQL migrations from your schema
dex db migrate    # Apply pending migrations
dex db push       # Push schema changes directly to the database
dex db studio     # Launch Drizzle Studio
```

### `dex install`

Reconcile enabled `@dex/*` packages based on `config/core/` and scaffold any missing starter files without overwriting your code:

```bash
dex install
dex install --packages router,server --no-install
```

### `dex sync`

Upgrade framework packages cleanly across versions, with optional template diff syncing:

```bash
dex sync --dry-run
dex sync --include-template --interactive
```

## API Client and Deployment

### `dex pie generate`

Generate a typed `@dex/pie` route-tree client from a JSON or YAML OpenAPI specification (`dex api` is an alias):

```bash
dex pie generate https://api.example.com/openapi.json --out lib/api.ts --prefix /api
```

### `dex deploy <target>`

Prepare deployment artifacts for `vercel`, `docker`, `cloudflare`, `netlify`, `railway`, or `render`:

```bash
dex deploy vercel --prod
dex deploy docker --dry-run
```

## Templates, Versions, and Docs

### `dex template`

Inspect official and cached templates or view file diffs for a release tag:

```bash
dex template list
dex template cache list
dex template cache clean --all
dex template diff v0.6.8
```

### `dex update`, `versions`, `use`, and `prune`

Manage multiple installed `dex` CLI versions under `~/.dex`:

```bash
dex update                 # Update to latest stable release
dex update --prerelease    # Update to latest prerelease
dex versions               # List installed versions (alias: dex list)
dex use v0.6.8             # Switch active CLI version
dex prune                  # Remove inactive cached versions
```

### `dex tag <patch|minor|major>`

Bump your project's SemVer version and create a matching git tag:

```bash
dex tag patch
```

### `dex saviour`

Browse version-matched Dex documentation directly from your terminal with quick links to `https://framework.dexx.systems/docs`.

### `dex --version`

Display the active CLI version, or pass `-f` inside a project to display the project's framework template version:

```bash
dex --version
dex --version -f
```

## Environment Variables

| Variable | Purpose |
|---|---|
| `DEX_HOME` | Custom Dex home directory (defaults to `~/.dex`) |
| `DEX_TEMPLATE_REPO` | Override template repository (`owner/repo`) |
| `DEX_TEMPLATE_TGZ` | Local template `.tgz` path |
| `DEX_TEMPLATE_URL` | Remote template `.tgz` URL |
| `DEX_PACKAGE_REPO` | Override package release repository (`owner/repo`) |
| `DEX_PACKAGE_TAG` | Override package release tag |
| `DEX_CACHE_DIR` | Custom template cache directory |
| `GITHUB_TOKEN` | GitHub token to avoid API rate limits during downloads |

## Next

Explore [Adapters](../adapters/) to add database, auth, storage, mail, cache, and queues, or jump to [Deployment](../deployment/).
