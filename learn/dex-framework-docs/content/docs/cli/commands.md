---
title: "Commands"
description: "Reference for all dex CLI commands grouped by project, development and shipping, data and codegen, version control, and CLI and docs."
---

# CLI Commands

Every stage of working with Dex is designed to run cleanly from the terminal. Whether you are building by hand or working alongside an agent, commands are grouped by responsibility across project setup, development and shipping, data and codegen, version control, and CLI and docs.

## Project

### `dex scaffold <dir>`

Create a new Dex workspace from an official release template, local cache, or archive path. See [Scaffold](./scaffold) for full options:

```bash
dex scaffold my-app
```

### `dex construct`

Reconcile all of `config/`: reads `config/core/`, `config/adapters/index.ts`, and `config/deploy/index.ts`, installs enabled core and adapter packages, scaffolds missing adapter, deploy, and userland stubs without overwriting your existing edits, and adds missing keys to `.env.example` (replaces `dex install`):

```bash
dex construct
dex construct --dry-run      # Preview files, env vars, and packages without writing to disk
dex construct --no-install   # Scaffold config stubs without installing packages
```

### `dex sync`

Upgrade framework packages in `packages/` across versions. `dex sync` performs strictly package-only upgrades with SHA-256 local-customization protection so modified package files are not overwritten silently:

```bash
dex sync --dry-run
dex sync --tag v0.6.14
```

### `dex template`

Inspect official and cached templates or view file diffs for a release tag:

```bash
dex template list
dex template cache list
dex template cache clean --all
dex template diff v0.6.8
```

## Development and Shipping

### `dex start`

Start the local development server and file watchers (`dex dev` works as an alias), or pass `-p` to run the compiled production server (`NODE_ENV=production`):

```bash
dex start
dex start --no-watch   # Disable file watchers
dex start -p           # Run the compiled production build
```

### `dex build`

Compile production client bundles, stylesheets, pre-rendered HTML and PPR shells, the generated `build/index.html` shell, and the `build/server` executable:

```bash
dex build
```

### `dex deploy <target>`

Prepare deployment artifacts for `vercel`, `docker`, `cloudflare`, `netlify`, `railway`, or `render`:

```bash
dex deploy vercel --prod
dex deploy docker --dry-run
```

## Data and Codegen

### `dex db <subcommand>`

Run your database schema and migration workflow directly through the Dex CLI. Any extra flags are forwarded to the underlying schema tool:

```bash
dex db generate   # Generate SQL migrations from your schema
dex db migrate    # Apply pending migrations
dex db push       # Push schema changes directly to the database
dex db studio     # Launch the visual database studio
```

### `dex pie generate`

Generate a typed `@dex/pie` route-tree client from a JSON or YAML OpenAPI specification (`dex api` works as an alias):

```bash
dex pie generate https://api.example.com/openapi.json --out lib/api.ts --prefix /api
```

## Version Control

### `dex tag <patch|minor|major>`

Bump your project's semantic version and create a matching git tag:

```bash
dex tag patch
dex tag minor --no-push
```

## CLI and Docs

### `dex self <update|list|use|prune>`

Manage installed `dex` CLI versions under `~/.dex` (replaces top-level `update`, `list`/`versions`, `use`, and `prune`):

```bash
dex self update                 # Update to latest stable release
dex self update --prerelease    # Update to latest prerelease
dex self list                   # List installed versions
dex self use v0.6.8             # Switch active CLI version
dex self prune                  # Remove inactive cached versions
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
