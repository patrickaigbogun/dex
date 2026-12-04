# Native Go CLI (`dex`)

Fast, zero-dependency Go binary (<5ms startup) managing scaffolding, builds, packages, versions, and docs.

## Commands

| Command | Purpose |
|---|---|
| `dex scaffold <dir>` | Scaffold a new project from release templates & packages |
| `dex install` | Reconcile `@dex/*` packages from `config/core/` |
| `dex construct [--dry-run]` | Install adapter peer deps & scaffold `config/adapters/` / `config/deploy/` stubs |
| `dex db <generate\|migrate\|push\|studio>` | Run Drizzle ORM commands via `bunx drizzle-kit` |
| `dex sync [--include-template] [--interactive]` | Upgrade `@dex/*` packages and sync upstream template diffs |
| `dex template <list\|cache\|diff>` | Inspect templates, cache tarballs, or upstream diffs |
| `dex build` | Compile client bundles, SSG HTML, CSS, and `build/server` |
| `dex start [-p] [--no-watch]` | Run dev server (`dex start`) or production server (`dex start -p`) |
| `dex deploy <provider> [--dry-run] [--prod]` | Prepare/deploy for `vercel`, `netlify`, `cloudflare`, `railway`, `render`, `docker` |
| `dex pie generate [spec]` | Generate typed `@dex/pie` API client from OpenAPI JSON/YAML |
| `dex update [version] [--force]` | Update `dex` CLI binary from GitHub Releases |
| `dex versions \| use <ver> \| prune` | Manage installed CLI versions under `~/.dex/versions/` |
| `dex saviour [topic\|--<topic>\|--update]` | Read embedded offline framework docs or refresh cached docs |

## Environment Variables

- `DEX_HOME`: Base Dex directory (default `~/.dex`)
- `DEX_CACHE_DIR`: Template/package download cache override
- `DEX_FETCH_TIMEOUT_MS`: Network fetch timeout in ms (default `30000`)
- `DEX_LOG_LEVEL`: Override log level (`debug`, `info`, `warn`, `error`)
- `GITHUB_TOKEN`: Avoid GitHub API rate limits during `scaffold` / `update`
