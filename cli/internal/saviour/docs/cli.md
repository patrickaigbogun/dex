# Native Go CLI (`dex`)

Fast, zero-dependency Go binary (<5ms startup) managing scaffolding, builds, packages, versions, and docs.

## Commands

| Command | Purpose |
|---|---|
| `dex scaffold <dir>` | Scaffold a new project from release templates & packages |
| `dex construct [--dry-run] [--no-install]` | Reconcile `config/core/`, `config/adapters/`, and `config/deploy/` |
| `dex sync [--dry-run] [--force]` | Upgrade `@dex/*` packages under `packages/` with SHA-256 modification protection |
| `dex template <list\|cache\|diff>` | Inspect templates, cache tarballs, or upstream diffs |
| `dex start [-p] [--no-watch]` | Run dev server (`dex start`) or production server (`dex start -p`) |
| `dex build` | Compile client bundles, SSG HTML, CSS, and `build/server` |
| `dex deploy <provider> [--dry-run] [--prod]` | Prepare/deploy for `vercel`, `netlify`, `cloudflare`, `railway`, `render`, `docker` |
| `dex db <generate\|migrate\|push\|studio>` | Run Drizzle ORM commands via `bunx drizzle-kit` |
| `dex pie [generate] [spec]` | Generate typed `@dex/pie` API client from OpenAPI JSON/YAML |
| `dex tag <patch\|minor\|major> [--no-push]` | Bump SemVer git tag and optionally push to origin |
| `dex self <update\|list\|use\|prune>` | Update `dex` CLI and manage installed versions under `~/.dex/versions/` |
| `dex saviour [topic\|--<topic>\|--update]` | Read embedded offline framework docs or refresh cached docs |

## Environment Variables

- `DEX_HOME`: Base Dex directory (default `~/.dex`)
- `DEX_CLI_REPO`: GitHub repo for `dex self update` (default `patrickaigbogun/dex`)
- `DEX_TEMPLATE_REPO`: GitHub repo for templates (default `patrickaigbogun/dex`)
- `DEX_CACHE_DIR`: Template/package download cache override
- `DEX_FETCH_TIMEOUT_MS`: Network fetch timeout in ms (default `30000`)
- `DEX_LOG_LEVEL`: Override log level (`debug`, `info`, `warn`, `error`)
- `GITHUB_TOKEN`: Avoid GitHub API rate limits during `scaffold` / `self update`
