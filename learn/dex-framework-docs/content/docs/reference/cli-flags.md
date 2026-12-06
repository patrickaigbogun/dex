---
title: "Cli Flags"
description: "Command-line flags, defaults, environment variables, and precedence rules for dex and dex-router."
---

# CLI Flags

The `dex` CLI is the front door to creating, updating, running, and deploying a Dex application. Every command below accepts flags that override your project configuration, which in turn overrides built-in defaults.

## Dex CLI (`dex`)

### `dex scaffold <dir>`

Create a new Dex project from a release template or local archive.

```bash
dex scaffold <dir> [options]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--repo <owner/repo>` | `patrickaigbogun/dex` | GitHub repository containing release templates |
| `--tag <tag\|latest>` | `latest` | Release tag to download the template from |
| `--prerelease` | `false` | Resolve the latest prerelease instead of a stable release |
| `--packages-repo <owner/repo>` | Template repo | GitHub repository containing `dex-package-*.tgz` assets |
| `--packages-tag <tag\|latest>` | Template tag | Release tag for framework packages |
| `--template <path>` | Unset | Local template `.tgz` archive path (skips GitHub) |
| `--template-url <url>` | Unset | Remote URL to a template `.tgz` archive (skips GitHub) |
| `--no-install` | `false` | Skip running `bun install` after scaffolding |
| `--no-cache` | `false` | Bypass the local template cache |
| `--fresh` | `false` | Force a fresh download of the template and packages |

### `dex install`

Reconcile enabled `@dex/*` packages from `config/core/` and scaffold missing starter files without overwriting your existing code.

```bash
dex install [options]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--packages <list>` | Resolved from `config/core/` | Comma-separated list of packages to install |
| `--tag <tag\|latest>` | `.dex/metadata.json` or `latest` | Release tag for framework packages |
| `--prerelease` | `false` | Resolve the latest prerelease instead of a stable release |
| `--repo <owner/repo>` | `patrickaigbogun/dex` | GitHub repository containing `dex-package-*.tgz` assets |
| `--no-install` | `false` | Skip running `bun install` |
| `--no-cache` | `false` | Bypass the local package cache |
| `--fresh` | `false` | Force a fresh download of packages |

### `dex construct`

Read `config/adapters/index.ts` and `config/deploy/index.ts`, install required peer packages, scaffold missing override files, and update `.env.example`.

```bash
dex construct [options]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--dry-run` | `false` | Preview files, environment variables, and packages without changing disk |
| `--no-install` | `false` | Scaffold config stubs without running `bun add` |

### `dex db <subcommand>`

Run Drizzle Kit database workflows directly through the Dex CLI. Any extra flags are forwarded to `drizzle-kit`.

```bash
dex db generate
dex db migrate
dex db push
dex db studio
```

### `dex sync`

Upgrade framework packages across versions, with optional interactive template diffing.

```bash
dex sync [options]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--dry-run` | `false` | Print packages that would be upgraded or added without changing disk |
| `--include-template` | `false` | Also inspect and sync upstream template file diffs |
| `--interactive` | `false` | Interactively select template files to sync (with `--include-template`) |
| `--repo <owner/repo>` | Metadata repo | Template and package repository |
| `--tag <tag>` | `latest` | Target release tag to sync |
| `--prerelease` | `false` | Resolve the latest prerelease instead of a stable release |
| `--force` | `false` | Force sync even if the project is already on the target version |
| `--no-install` | `false` | Skip running `bun install` |
| `--no-cache` | `false` | Bypass the local template cache |
| `--fresh` | `false` | Force a fresh fetch |

### `dex template <list|cache|diff>`

Inspect official and locally cached templates, manage cached archives, or compare template file changes against a release tag.

```bash
dex template list
dex template cache list
dex template cache clean --all
dex template diff [tag]
```

### `dex update`

Download and activate a new `dex` CLI binary under `~/.dex/versions/`.

```bash
dex update [version] [options]
```

| Flag / Argument | Default | Description |
|-----------------|---------|-------------|
| `[version]` | `latest` | Specific version tag to download and activate |
| `--prerelease` | `false` | Update to the latest prerelease instead of a stable release |
| `--force` | `false` | Force re-download even if already on this version |
| `--repo <owner/repo>` | `patrickaigbogun/dex` | Repository containing release binaries |

### Version Management (`versions`, `use`, `prune`, `tag`)

Manage installed CLI versions or bump your project's SemVer tag.

```bash
dex versions
dex list
dex use <version>
dex prune
dex tag <patch|minor|major>
```

### `dex pie generate`

Generate a typed `@dex/pie` API client from a local or remote OpenAPI specification (`dex api` is an alias).

```bash
dex pie generate [spec-url-or-file] [options]
```

| Flag / Argument | Default | Description |
|-----------------|---------|-------------|
| `[spec-url-or-file]` | Config `apiSpec` | OpenAPI JSON or YAML file path or URL |
| `--out <path>` | `core/api/generated.ts` | Destination TypeScript output file |
| `--prefix <prefix>` | `/api` | Path prefix to strip from the generated route tree |
| `--url <baseUrl>` | Config `apiUrl` | Default API base URL for client initialization |

### `dex start`

Run the development server with file watchers, or pass `-p` to run the compiled production server.

```bash
dex start [options]
```

| Flag | Default | Description |
|------|---------|-------------|
| `-p` | `false` | Run the production server with `NODE_ENV=production` |
| `--no-watch` | `false` | Disable file watchers in development mode |

### `dex build`

Build production client bundles, CSS, pre-rendered HTML and PPR shells, and the compiled `build/server` binary.

```bash
dex build
```

### `dex deploy <target>`

Deploy or prepare deployment artifacts for `vercel`, `netlify`, `cloudflare`, `railway`, `render`, or `docker`. For `vercel`, `dex deploy` builds the `.vercel/output` bundle and executes the Vercel CLI directly (unless `--dry-run` is set). For `netlify`, `cloudflare`, `railway`, `render`, and `docker`, it generates the required deployment configuration files and prints the provider deploy command (`--prod` passes production flags to `vercel` and switches the `netlify` command hint to production).

```bash
dex deploy <target> [options]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--dry-run` | `false` | Prepare deployment artifacts without invoking the provider CLI |
| `--prod` | `false` | Use production mode (passed to `vercel`, and switches the `netlify` command hint to production) |

### `dex saviour`

Browse version-matched Dex documentation directly from your terminal.

```bash
dex saviour [topic]
dex saviour --helpme
dex saviour --update
```

| Flag / Argument | Description |
|-----------------|-------------|
| `[topic]` or `--<topic>` | Show documentation for a specific topic or alias |
| `--helpme` | List all available documentation topics |
| `--update` | Refresh cached documentation |

### Version Flags

| Flag | Description |
|------|-------------|
| `-v`, `--version` | Print the active CLI version |
| `--version -f`, `-v -f` | Print the CLI version alongside the project template version |

## Router CLI (`dex-router`)

The router generator runs automatically during `dex start` and `dex build`. You can also invoke it directly when customizing scripts.

```bash
bunx dex-router generate [options]
bunx dex-router watch [options]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--pagesDir <path>` | `web/pages` | Directory containing route page components |
| `--layoutsDir <path>` | `web/layouts` | Directory containing layout modules |
| `--outRoutesTs <path>` | `.dex/generated/routes.ts` | Output path for the generated TypeScript routes file |
| `--outRoutesJson <path>` | `.dex/generated/manifest.json` | Output path for the generated JSON route manifest |
| `--outLayoutsTs <path>` | `.dex/generated/layouts.ts` | Output path for the generated TypeScript layouts map |

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `DEX_HOME` | Custom Dex home directory (defaults to `~/.dex`) |
| `DEX_TEMPLATE_REPO` | Default template repository (`owner/repo`) |
| `DEX_TEMPLATE_TGZ` | Local template `.tgz` archive path (skips GitHub) |
| `DEX_TEMPLATE_URL` | Remote template `.tgz` URL (skips GitHub) |
| `DEX_PACKAGE_REPO` | Repository (`owner/repo`) for `dex-package-*.tgz` assets |
| `DEX_PACKAGE_TAG` | Release tag for `dex-package-*.tgz` assets |
| `DEX_CACHE_DIR` | Custom cache directory for template downloads |
| `DEX_TEMPLATE_CACHE_TTL_MS` | Cache lifetime in milliseconds for `latest` templates (default: `1800000`) |
| `DEX_FETCH_TIMEOUT_MS` | Network timeout in milliseconds for GitHub requests (default: `30000`) |
| `GITHUB_TOKEN` | GitHub token to raise API rate limits during downloads |

## Precedence

When the same setting appears in multiple places, Dex resolves it in this order:

1. CLI flags passed on the command line
2. Project configuration values (`config/core/` or `dex.config.*`)
3. Built-in defaults

## See Also

- [CLI Commands](../cli/commands): Workflow examples for day-to-day commands
- [Config Schema](./config-schema): Configuration file options
