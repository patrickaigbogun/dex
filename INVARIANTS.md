# Dex Repository Invariants

Non-negotiable rules for contributors and AI agents working in `patrickaigbogun/dex`.
Every change must preserve these invariants. Do not revert or bypass them without explicit approval from the maintainer.

## Configuration & Legacy Rules
1. **No legacy fallbacks:** Dex standardizes strictly on `config/core/index.{ts,js,mjs,json}`, `config/adapters/index.{ts,js,mjs,json}`, and `config/deploy/index.{ts,js,mjs,json}`. Never re-introduce `dex.config.*`, `config/dex.config.*`, `package.json#dex`, `core/bootstrap/` (`isLegacy`), or flat top-level compatibility fields.
2. **Single canonical names:** Every CLI command and flag has one canonical name. Do not add undocumented duplicate aliases (`dev`, `api`, `upgrade`, `ls`, `--to`, `--mode`, camelCase flag aliases).
3. **Zero inline escape hatches:** Never add inline rule-suppression comments (such as `// dex-allow`) to user-facing verification rules.

## CLI & Package Distribution
4. **Grouped CLI surface:** Keep commands cleanly grouped under `Project` (`scaffold`, `construct`, `sync`, `template`), `Development & Shipping` (`start`, `build`, `deploy`), `Data & Codegen` (`db`, `pie`), `Version Control` (`tag`), and `CLI & Docs` (`self <update|list|use|prune>`, `saviour`). Do not re-add top-level `install`, `update`, `use`, `versions`, `list`, or `prune`.
5. **Adapters come from releases, never npm:** `dex construct` and `dex sync` must download and SHA-256 verify `dex-adapter-*.tgz` from releases into `packages/adapters/<name>`, ensure `"packages/adapters/*"` is in `package.json` `workspaces`, and link `"workspace:*"`. Never run `bun add @dex/adapter-*` from npm.
6. **Namespaced `packages/index.ts`:** `writePackagesIndex` must emit `export * as <ident> from './<pkg>/src/index'` (never bare `export *`) so `core` and `server` do not collide with `TS2308` duplicate exports.
7. **Package-only `dex sync` with SHA-256 protection:** `dex sync` upgrades `packages/*` and `packages/adapters/*` only (no blind template file overwrites) and skips any package whose on-disk SHA-256 differs from `.dex/metadata.json` `packageHashes` unless `--force` is passed.
8. **Scoped global version flags:** `-v` / `--version` applies only at top level (`dex -v`), never hijacking subcommands such as `dex db generate --version`.

## Runtime, Assets & Privacy
9. **Hidden auto-generated HTML shell:** Dex auto-generates `.dex/generated/index.html` (injecting `/__dev/reload` strictly in dev mode, never in prod) and compiles dev assets into `.dex/generated/assets/`. Starter templates must not include boilerplate `web/public/index.html`.
10. **Root static assets in `web/public/`:** `dexPrepareBuild` copies all user files in `web/public/` into `build/`, and both dev and prod servers serve them at root URLs (`/favicon.ico`, `/robots.txt`, `/images/*`) with canonical symlink containment, while blocking `index.html`, `__dex-shell.html`, `__ssg`, `__ppr`, `server`, `server.exe`, `*.map`, and dotfiles.
11. **Zero Bun telemetry by default:** The Go CLI injects `DO_NOT_TRACK=1` unless explicitly overridden, starter templates include `bunfig.toml` with `telemetry = false`, and generated Dockerfiles include `ENV DO_NOT_TRACK=1`.
12. **Centralized site and docs URLs:** All framework, CLI, and installer URLs derive from `DEX_SITE_URL` / `DEX_DOCS_URL` (and Go `-ldflags` `core.SiteBaseURL` in `release.yml`). Do not scatter hardcoded domain URLs across packages.

## Testing & Verification
13. **No mock tests:** Do not write mock-based unit tests for CLI commands, network fetches, or build/install flows. Verify real execution using real compiled binaries, real tarballs, real local HTTP servers, real `bunx tsc --noEmit`, and real `dex build`.
14. **Review both code and tests:** Every code review must inspect production source directly (never trusting green tests alone) and reject any mocked or string-only test.
