---
title: "Commands"
description: "Reference for all dex CLI commands including start, build, construct, db, install, sync, deploy, pie, and saviour."
---

# CLI Commands

Every stage of working with Dex is designed to run cleanly from the terminal. Whether you are building by hand or working alongside an agent, these commands cover local development, adding capabilities, database changes, reading documentation, and production builds.

## Development and Production

### `dex start`

Start the local development server and file watchers (`dex dev` works as an alias):

```bash
dex start
dex start --no-watch   # Disable file watchers
```

### `dex build`

Compile production client bundles, stylesheets, pre-rendered HTML and PPR shells, and the `build/server` executable:

```bash
dex build
```

### `dex start -p`

Run the compiled production build (`NODE_ENV=production`):

```bash
dex start -p
```

## Capabilities, Packages, and Database

### `dex construct`

Read `config/adapters/index.ts` and `config/deploy/index.ts`, install the required packages, scaffold typed config override files without overwriting your existing edits, and add missing keys to `.env.example`:

```bash
dex construct
dex construct --dry-run      # Preview files, env vars, and packages without writing to disk
dex construct --no-install   # Scaffold config stubs without installing packages
```

### `dex db <subcommand>`

Run your database schema and migration workflow directly through the Dex CLI. Any extra flags are forwarded to the underlying schema tool:

```bash
dex db generate   # Generate SQL migrations from your schema
dex db migrate    # Apply pending migrations
dex db push       # Push schema changes directly to the database
dex db studio     # Launch the visual database studio
```

### `dex install`

Reconcile enabled `@dex/*` packages based on `config/core/` and scaffold any missing starter files without overwriting your existing code:

```bash
dex install
dex install --packages router,server --no-install
```

### `dex sync`

Upgrade framework packages cleanly across versions, with optional template diff inspection:

```bash
dex sync --dry-run
dex sync --include-template --interactive
```

## API Client and Deployment

### `dex pie generate`

Generate a typed `@dex/pie` route-tree client from a JSON or YAML OpenAPI specification (`dex api` works as an alias):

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

Bump your project's semantic version and create a matching git tag:

```bash
dex tag patch
```

### `dex saviour`

Browse version-matched Dex documentation directly from your terminal so both you and your agents can look up accurate guides without leaving the command line, with quick links to `https://framework.dexx.systems/docs`:

```bash
dex saviour
```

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

Explore [Adapters](../adapters/) to add a database, authentication, file storage, email, caching, or background queues, or jump to [Deployment](../deployment/).
