# Changelog

All notable changes to the Dex framework, packages, templates, and CLI are documented in this file.

## [v0.7.1] - 2026-12-17

### Fixed
- Updated `dex construct` to automatically download, SHA-256 verify, and extract enabled adapter and deployment adapter tarballs from releases into local workspace packages and link them automatically, instead of attempting to install them from npm.
- Updated `dex sync` to also upgrade installed adapter packages with SHA-256 local-customization protection.
- Changed generated package barrel exports to namespaced re-exports so core and server modules no longer produce duplicate export errors during TypeScript checking.
- Centralized Dex site and documentation base URLs behind environment variables and release build flags for single-place domain updates.

## [v0.7.0] - 2026-12-16

### Changed
- Reorganized the CLI into clear command groups covering project setup, development and shipping, data and codegen, version control, and CLI self-management.
- Merged core package reconciliation into `dex construct` so a single command reconciles core packages, adapters, deployment stubs, and dependencies from project configuration.
- Grouped CLI self-management commands under `dex self` with SemVer-sorted version listings, safe empty pruning, and isolated CLI release lookup.
- Simplified `dex sync` to strictly upgrade framework packages and added SHA-256 fingerprinting to skip locally customized packages unless forced.
- Removed undocumented duplicate command and flag aliases so every command and flag has one canonical name.

### Added
- Automatic HTML shell generation with development live-reload injection strictly in development mode, removing boilerplate HTML from starter templates.

### Fixed
- Copied and served static files from the public directory at root URLs across both development and production builds with canonical symlink containment and safe internal file blocking.
- Preserved clean HTML shells for server-rendered and single-page routes when the home page is statically prerendered, and applied asset cache-busting to partial prerender preludes.
- Scoped top-level version flags so subcommands can handle their own flags without interception, and normalized relative paths consistently across CLI commands.

## [v0.6.14] - 2026-12-13

### Added
- Hosted installer scripts at `framework.dexx.systems/install.sh` and `framework.dexx.systems/install.ps1` with Bun version detection, a supported version range, permission prompts, breaking-change warnings, and an optional Dex-isolated Bun runtime that leaves global Bun untouched.
- Default Bun telemetry opt-out across CLI commands, scaffolded project templates, and generated production Dockerfiles while still respecting an explicit user override.

### Changed
- Standardized strictly on the modular `config/` directory across the framework, CLI, templates, and documentation by removing legacy single-file configuration, package metadata, and bootstrap fallbacks.
- Updated the roadmap through the `v0.6` milestones and outlined upcoming `v0.7` goals.

## [v0.6.13] - 2026-12-06

### Fixed
- Prevented static index pages from intercepting server-rendered root routes and subdomain routes on Vercel deployments.
- Preserved the clean HTML shell for server-rendered pages in hybrid Vercel builds so prerendered home page metadata and loader data do not leak into other routes.
- Wired CSRF protection and proxy header trust in Vercel serverless functions using runtime configuration so secrets and environment-gated settings resolve at runtime rather than build time.
- Hardened Vercel client data endpoints to require an explicit path parameter, reject path traversal attempts, pass request cookies to page loaders, and return safe error responses on loader failures.
- Applied asset cache-busting to prerendered pages bundled inside Vercel serverless functions.
- Improved static deployment checks to handle aliased re-exports, directory barrel exports, spread overrides, and browser API detection without following symlinks or raising false positives.
- Eliminated duplicate CLI deployment warnings, unified Vercel adapter warning reporting, and hardened custom build output directory resolution in the CLI.
- Aligned deployment and logging documentation with actual CLI behavior and proxy request ID rules.

## [v0.6.12] - 2026-12-06

### Added
- Native Bun runtime support for Vercel deployments, enabling API routes, server-side rendering, and Bun-native adapters with structured JSON stdout logging for Vercel Runtime Logs and Observability.
- Explicit deployment guardrails that block Cloudflare and Netlify deployments when server-rendered routes are detected, listing the affected pages and advising static alternatives or full-stack targets.
- Explicit CLI warnings for ephemeral log files on Vercel, undeployed API routes on static targets, and Bun-specific APIs referenced in browser frontend code.

### Fixed
- Respected custom build output directories when invoking the Netlify CLI during deployment.

### Changed
- Updated deployment and logging documentation with a clear target capability breakdown across container hosts, Vercel, Cloudflare, and Netlify.

## [v0.6.11] - 2026-12-06

### Fixed
- Fixed route precedence transitivity when comparing root paths against nested catch-all routes.
- Fixed CLI OpenAPI spec transport configurability so HTTPS-to-HTTP redirect downgrade protection is verified against real TLS handshakes.

### Changed
- Replaced mock-heavy and string-only checks across the framework, adapters, deploy targets, and CLI test suites with real TCP server requests, structured TOML and YAML parsing, TypeScript compiler diagnostics, and runtime bundle execution.

## [v0.6.10] - 2026-12-06

### Security
- Enforced canonical symlink containment across static asset serving, prerendered HTML, local file storage listing, build output directories, and CLI template sync cleanup.
- Required explicit allowed hosts in production when subdomain routing or proxy headers are enabled, and gated development-only endpoints strictly to development mode.
- Hardened client bundle loader stripping against Unicode escapes, destructured exports, CommonJS patterns, and symlinked page files.
- Enforced asynchronous validation handling across all supported schema styles and rejected prototype-polluting keys at object schema creation.
- Required strong secrets in production for authentication, enforced TLS by default when mail credentials are configured, redacted credentials from mail and server error logs, and blocked untrusted cross-origin redirects and API client base URL overrides by default.
- Enforced HTTPS and verified digest sidecars for cached CLI templates and release assets.

### Fixed
- Propagated server-side rendering shell errors as HTTP 500 responses instead of blank success responses, streamed compressed responses asynchronously without buffering full streams in memory, and drained active connections before forced shutdown.
- Fixed nested layout outlet rendering, catch-all route precedence, head metadata restoration across client navigations, and dynamic API client segment and retry handling.
- Fixed SQLite `file:` URL handling, enabled WAL and foreign key defaults, added database transactions, fixed Redis cache reconnect races, and added resilient BullMQ worker connection defaults and error handling.
- Fixed Docker, Vercel, Netlify, and Cloudflare deployment outputs so server binaries and internal prerender artifacts are never exposed publicly, and wired the CLI deploy command to invoke provider CLIs consistently.

### Changed
- Reorganized the documentation around user concepts with a dedicated Packages reference chapter, Monokai Pro syntax highlighting, and Fira Code for code blocks.

## [v0.6.9] - 2026-12-04

### Added
- Go CLI `dex saviour` command with embedded, version-matched documentation guides, topic aliases, direct `framework.dexx.systems/docs` links, version footnotes, and online refresh via `dex saviour --update`.
- New Adapters documentation section covering `config/adapters/`, `dex construct`, Drizzle ORM, Better Auth, storage, email, caching, and queues.

### Changed
- Converted the documentation site metadata to Fumadocs format across root and subfolder sections to restore linear sidebar ordering from Getting Started through Reference.
- Rewrote core documentation pages from a human-first, usage-focused perspective aligned with `v0.6` features.
- Updated all framework error documentation links to `https://framework.dexx.systems/docs`.

## [v0.6.8] - 2026-12-04

### Added
- Built-in structured logging via `logger` and `createLogger` exported from `@dex/core` and `@dex/server`, supporting `debug`, `info`, `warn`, `error`, and scoped `child` loggers.
- Persistent top-level `logs/dex.log` output with automatic size and daily UTC rotation, symlink protection, and configurable retention, with `logs/` added to `.gitignore`.
- Elysia request correlation middleware via `dexLoggerPlugin` issuing and echoing `x-request-id` headers, deriving per-request `log` instances, and redacting raw request bodies from validation errors.
- Optional `installConsoleCapture` and `installFetchLogging` helpers that record application console calls and outgoing HTTP requests with stripped query strings and credentials without duplicating terminal output.
- Configurable `server.logging` support in development and production servers that automatically routes the shared `logger` singleton to `logs/dex.log` and cleans up cleanly on stop or startup errors.

## [v0.6.7] - 2026-12-04

### Added
- Dedicated `config/deploy/` configuration contract with `defineDeployConfig`, `loadDeployConfig`, and `getEnabledDeployTargets`.
- Six opt-in deploy adapter packages for Vercel, Docker, Cloudflare, Netlify, Railway, and Render.
- Extended `dex construct` to read `config/deploy/index.*`, scaffold typed deploy override stubs, and preview deploy targets in `--dry-run` mode.
- Added all six deploy adapter packages to release archive builds.

## [v0.6.6] - 2026-12-04

### Added
- Zero-dependency `@dex/shared` leaf package consolidating lazy environment resolution, formatted error reporting with docs links, unified config file loading, and URL and relative-path safety helpers.

### Changed
- Deduplicated config file discovery and loading across `@dex/core` and `@dex/dev` to use `@dex/shared`, rejecting non-object and null configuration exports consistently.
- Added `@dex/shared` to workspace type builds, release package archives, and Go CLI default and split-config package resolution.

## [v0.6.5] - 2026-12-04

### Fixed
- Fixed template diff generation in the release workflow and excluded test and dependency folders from packaged release archives while adding all six adapter packages to release builds.
- Fixed release asset publishing so template and package archive directories are not duplicated as CLI binary assets.
- Fixed Go CLI argument parsing so explicit `--flag=false` and `--flag=0` values evaluate to false, and forwarded all flags cleanly in `dex db`.
- Hardened archive extraction, template syncing, and file scaffolding against symlink and dangling-symlink traversal, blocked HTTPS-to-HTTP downgrade redirects, evicted poisoned cache hits on checksum mismatch, and fixed zero timeout handling.
- Improved `dex construct` to handle helper exports before `export default`, scaffold `drizzle.config.ts` when the database adapter is enabled, and install `drizzle-kit` as a development dependency.
- Fixed curated templates for typed API calls, authentication layout wiring, static metadata exports, and pinned Dockerfiles.

## [v0.6.4] - 2026-12-04

### Fixed
- Hardened `dexCsrf` to enforce strict double-submit cookie-to-header validation with constant-time comparison, automatic rotation of stale cookies on safe requests, `Secure` flags on HTTPS, and production-only `/__dev/` enforcement.
- Wired `injectDevConsoleScript` into the development server so browser console logs and uncaught errors forward to the terminal, and added `Origin` checks, payload size caps, and ANSI stripping to `dexDevConsoleRouter`.
- Extended `dexCompression` to compress `Response` payloads, handle symbolic statuses cleanly, and avoid emitting duplicate `Set-Cookie` headers.
- Fixed `dexAssetsRoute` to return `404` instead of `500` with path disclosure on missing files or directories, enabled `HEAD` requests in `dexSpaFallback`, and prevented infinite redirects on root-prefix subdomains.
- Fixed ISR to avoid caching crashed React renders as `200 OK` HTML and prevented request cookies from leaking into public ISR cache entries.
- Updated `dexMacros` to apply `Cache-Control` headers only on 2xx responses, updated `mountApp` to ignore whitespace-only root nodes during hydration detection, and added support for `export const api` in dev and prod servers.
- Hardened router and Pie URL guards against backslash and control-character bypasses, fixed cross-subdomain redirects, prevented retrying caller-aborted requests, fixed `treatyPie` header precedence, cloned `v.*.default()` object and array defaults, and added scoped validation propagation in `dexValidate`.
- Hardened all six full-stack adapters: fixed SMTP `STARTTLS` socket filtering, timeouts, bare reply parsing, and smuggling protection; switched SQLite Drizzle to `bun-sqlite`; fixed `provider: 'better-auth'` string handling and function `url` getters in cache and queue adapters; added `null` caching and stampede coalescing in `remember()`; fixed IPv6 Redis URL parsing; and added all adapters to `build:types`.

## [v0.6.3] - 2026-12-04

### Added
- Dedicated `config/adapters/` configuration contract with `defineAdaptersConfig` and `loadAdaptersConfig`, kept cleanly separate from `config/core/`.
- Go CLI `dex construct` command that reads `config/adapters/`, installs required first-class adapter peer dependencies, scaffolds thin config override stubs without overwriting user edits, and updates `.env.example`.
- Go CLI `dex db` commands for Drizzle `generate`, `migrate`, `push`, and `studio`.
- Six modular, lazy-env, provider-agnostic adapter packages:
  - `@dex/adapter-db` with first-class Drizzle ORM ergonomics on Bun native SQL drivers.
  - `@dex/adapter-auth` with first-class Better Auth integration, Elysia mounting, and `requireAuth` route macros.
  - `@dex/adapter-storage` with S3 via `Bun.S3Client`, safe local filesystem storage, and typed browser storage helpers.
  - `@dex/adapter-mail` with built-in zero-dependency SMTP transport, generic HTTP API transport, and optional queue delegation.
  - `@dex/adapter-cache` with first-class Bun native Redis caching and pluggable custom providers.
  - `@dex/adapter-queue` with the `Queueable` interface, first-class BullMQ driver, and pluggable custom queue drivers.

## [v0.6.2] - 2026-12-04

### Added
- Built-in CSRF protection via `dexCsrf` backed by `Bun.CSRF`.
- Automatic Zstd and Gzip response compression via `dexCompression` backed by `Bun.zstdCompressSync` and `Bun.gzipSync`, enabled by default in production.
- Browser-to-terminal console forwarding in development via `dexDevConsoleRouter` and `injectDevConsoleScript`.
- Native `Bun.CookieMap` cookie access passed directly into route `loader` contexts.
- Declarative Elysia route caching macros via `dexMacros` and Web Standard handler mounting via `mountWebHandler`.
- Direct Elysia OpenAPI-to-Pie client generation via `generatePieFromElysia`.

### Changed
- Replaced regex-based `loader` export detection in route generation with `Bun.Transpiler.scan`.

## [v0.6.1] - 2026-12-04

### Changed
- Moved standalone production server compilation in `dex build` to in-process `Bun.build` compilation with structured error reporting.
- Replaced route-watcher and client-bundler subprocesses in `dex dev` with in-process route watching and debounced in-process `Bun.build` bundling, ensuring server-only `loader` exports and server imports are stripped consistently in both development and production.

## [v0.6.0] - 2026-12-04

### Added
- In-process `Bun.build` client and Vercel bundling with support for custom build plugins.
- Automatic AST-based stripping of server-only `loader` exports and server imports from client browser bundles.
- Native Elysia Standard Schema validation support with `dexValidationErrorHandler` for consistent validation error responses across both built-in schemas and external libraries like Zod, Valibot, and ArkType.
- Graceful server shutdown on `SIGINT` and `SIGTERM` with direct port binding and automatic retry when a port is in use.

### Changed
- Upgraded core dependencies to React `19.3.1`, Elysia `1.4.32`, and Eden `1.4.9`.
- Replaced regex HTML manipulation in head metadata, Google Fonts, and prerender injection with `Bun.HTMLRewriter`.
- Replaced hand-rolled dev-reload SSE framing and overlapping file watchers with native Elysia `sse` streaming and clean watcher teardown.
- Refactored `<Head />` to render native React 19 metadata elements and updated `useHead` to clean up tags and restore document titles on unmount.
- Replaced route generation subprocesses in builds with direct in-process generation, and adopted `Bun.env`, `Bun.Glob`, and `Bun.CryptoHasher`.

## [v0.5.9] - 2026-12-02

### Fixed
- Aligned server rendering and prerendering Suspense boundaries with the client router to prevent React 19 hydration mismatches on SSR, SSG, ISR, and PPR pages.
- Updated `useLoaderData` to unwrap pending promises automatically via React `use`, giving pages a single consistent API across SSR, ISR, PPR, and client navigation.
- Preserved layout and page component state across query parameter changes on the same route, placed `GlobalLayout` inside `LoaderDataContext`, and propagated `/__dex/data` server errors to `RouterErrorBoundary`.
- Sanitized production HTTP 500 responses from route rendering and data loaders so internal error details are never leaked.
- Hardened request host validation against invalid-port `Host` and `X-Forwarded-Host` headers, rejected cross-origin or malformed paths on `/__dex/data`, and added server-side subdomain pathname rewriting.
- Keyed ISR cache entries by pathname and query string to prevent cross-query cache poisoning and pruned cache version metadata on LRU eviction.
- Hardened route cache invalidation when output directory depth changes, made generated file writes atomic, and fixed fallback watcher subdirectory rescans.
- Fixed Go CLI `SHA256SUMS` downloads for the `latest` release tag, propagated parse errors from split configuration files, and checked file close errors during downloads.

## [v0.5.8] - 2026-12-02

### Added
- Persistent route caching for file-system route generation to reuse parsed route metadata across runs and skip rewriting generated route and manifest files when output is unchanged.
- Automated test coverage reporting for both framework packages and the Go CLI in continuous integration.
- Published benchmark comparison tables in CI job summaries and downloadable benchmark result artifacts on every run.

### Changed
- Switched the development route and layout file watcher to recursive watching to reduce file descriptor and memory overhead, with automatic fallback when recursive watching is unavailable.
- Updated the continuous integration Go toolchain to match the current release environment.

### Fixed
- Fixed Partial Prerendering build-time static shell generation so Suspense boundaries that read `useLoaderData` postpone cleanly for request-time resumption.

## [v0.5.7] - 2026-12-02

### Added
- Native React 19 Partial Prerendering with build-time static shell generation and request-time streaming resumption.
- Client-side route data refreshing on navigation so `useLoaderData` always reflects the active route.
- Bounded least-recently-used eviction for the in-memory Incremental Static Regeneration cache.
- Resilient development error handling that keeps the dev server running while displaying descriptive errors, suggested fixes, and documentation links in both the terminal and browser.

### Changed
- Refactored the client router onto native React 19 lazy loading and Suspense boundaries for seamless hydration with server-rendered and partially prerendered pages.
- Bundled production routes, layouts, and global layouts directly into compiled production server binaries.
- Replaced silent fallbacks across configuration loading, route and layout imports, prerendering, deployment preparation, and CLI package management with explicit, actionable errors.
- Made release checksum verification strictly mandatory in the Go CLI.

### Removed
- Removed the legacy TypeScript CLI workspace package now that the native Go CLI is the sole supported CLI.

## [v0.5.6] - 2026-11-28

### Added
- Streaming Server-Side Rendering with per-request data loaders, safe JSON hydration serialization, and automatic head metadata and font injection.
- Incremental Static Regeneration with an in-memory stale-while-revalidate cache, deduplicated background revalidation, and on-demand path invalidation.
- Partial Prerendering with immediate static shell streaming and out-of-order Suspense dynamic hole resolution.
- Client `useLoaderData` hook with automatic hydration from server-rendered loader payloads.

### Changed
- Wired SSR, ISR, and PPR rendering directly into both development and production servers.
- Expanded `RenderStrategy` to support `spa`, `ssg`, `ssr`, `isr`, and `ppr` across all packages.

## [v0.5.5] - 2026-11-28

### Changed
- Migrated all curated starter templates to the `v0.5` modular configuration layout and removed the unused ISR placeholder template.
- Consolidated shared environment, head metadata, and Google Fonts utilities across framework packages.
- Narrowed the `RenderStrategy` type to currently supported modes, removed unused module-level render exports, and added runtime warnings when unimplemented strategies fall back to SPA.
- Aligned the TypeScript CLI with the Go CLI by removing obsolete `mpa` scaffolding and fixing generated API client and stylesheet scaffolding.

## [v0.5.4] - 2026-11-28

### Added
- Native GitHub release channel support with `--prerelease` across `dex scaffold`, `dex install`, `dex sync`, and `dex update`, defaulting to `latest` and persisting the selected channel per project.
- Checksum verification for downloaded template archives during `dex scaffold`.

### Changed
- Removed the obsolete `mpa` template mode from `dex scaffold` and `dex template list`.
- Improved package install and sync speed with connection reuse, a single release lookup per command, and concurrent package downloads.
- Made CLI version switching atomic on Unix and surfaced filesystem errors clearly on Windows.

### Fixed
- Fixed `dex install` to generate valid API client imports and scaffold missing stylesheet files.
- Fixed `dex sync` to automatically add newly enabled packages to project dependencies.

## [v0.5.3] - 2026-11-28

### Changed
- Updated `dex deploy` output to clearly distinguish between providers that deploy directly and providers that prepare configuration files.

### Fixed
- Updated generated Dockerfiles to work with the `v0.5` configuration layout and pinned the Dex CLI version.
- Added Dockerfile generation for Railway and Render deployments.
- Removed the unused Netlify Functions API redirect from generated Netlify configs and clarified static SPA configuration for Netlify and Cloudflare.

## [v0.5.2] - 2026-11-28

### Added
- Declarative `<Redirect />` component and active state attributes on `<Link>`.
- Automatic scroll restoration on navigation, including scroll-to-top, `#hash` anchor scrolling, opt-out support, and Back/Forward position restoration.
- Dynamic `<Head />` component and `useHead` hook for updating page titles, descriptions, OpenGraph, and Twitter Card metadata on client navigation.
- Automatic discovery for custom loading, error, and not-found UI conventions, paired with a brief delay to prevent loading flashes on fast transitions.
- Development error overlay showing error details and stack traces while keeping production error screens generic.

## [v0.5.1] - 2026-11-28

### Added
- Support for `--flag=value` syntax and `--no-watch` forwarding in the CLI.
- Automatic SSG hydration in client mounting when prerendered markup is already present.

### Fixed
- Fixed CLI configuration loading to read split configuration files alongside the index file.
- Fixed production builds to inline public environment variables, respect custom build output directories, and invoke `onGenerate` plugin hooks.
- Fixed nested server and build configuration options so they normalize consistently across dev, production, and prerendering.
- Fixed `dex --version -f` to locate the project root from nested subdirectories, and fixed `dex tag` output when no `origin` remote is configured.

## [v0.5.0] - 2026-11-25

### `@dex/core` & Config-as-Composition
- Added **`@dex/core`** package (`framework/packages/core/`) replacing userland `core/bootstrap/*` and `core/runtime/*` with opt-in composition (API-only, frontend-only, and full-stack) and `DexPlugin` lifecycle hooks (`onGenerate`, `onBeforeBuild`, `onAfterBuild`, `onServer`).
- Moved framework configuration to **`config/core/`** (flat `index.ts` exporting `router.ts`, `server.ts`, `api.ts`, `build.ts`, with backward compatibility for legacy `dex.config.*`).
- Moved generated artifacts from `core/router/.generated/*` and `core/api/generated.ts` to **`.dex/generated/`**, removing the userland `core/` folder from `templates/starter` and `templates/spa`.
- Updated `dexBuild` to statically bundle `config/core/*` and `routes/api/*` into the standalone `build/server` binary.

### Refined Framework & CLI Updates
- Added **`dex install`** reconciler (Go & TS CLIs): reads `config/core/`, installs only enabled `@dex/*` packages, and scaffolds missing userland starter files without overwriting existing code.
- Upgraded **`dex sync`** to safe package-only upgrades by default (`--dry-run`, multi-version jump safe, `SHA256SUMS` verification, `--include-template` opt-in).
- Added `SHA256SUMS` binary verification to **`dex update`** and added **`dex prune`** (symlink-safe cleanup of inactive versions in `~/.dex/versions/`).

## [v0.4.0] - 2026-11-24

### Performance & Benchmarking
- Added 6-suite benchmark harness (`framework/benchmarks/`) covering route generation, 1k-route matching, SSG prerender throughput, client ESM bundle budgets, server/SSE fan-out, watcher memory, and Go CLI latency, enforced in CI via `bun run bench:check`.
- Optimized `@dex/router` `findMatchingRoute` with a `WeakMap`-cached O(1) static map and first-segment bucket index (28x faster on 1,000 routes).

### Deployments & Production Readiness
- Added **Vercel Build Output API v3** adapter (`dexBuildVercel`) with automated CI contract test suite (`vercel-deploy.test.ts`), immutable `/assets/*` headers, subdomain rewrites, `/__dev/*` 404 blocking, and bundled Elysia serverless function (`api.func`).
- Stripped the `/__dev/reload` SSE script automatically from production HTML in `dexPrepareBuild`.
- Added `dex deploy <vercel|netlify|cloudflare|railway|render|docker>` in Go and TS CLIs, provider config generators (`dexPrepareProvider`), and official Dex-CLI-powered multi-stage `Dockerfile` & `docker-compose.yml` (`templates/docker/`).

### Validation, Watchers & Templates
- Added `@dex/validation` (zero-dep Standard Schema v1 & Zod-compatible validation with built-in `v.*` builder, `dexValidate` Elysia middleware, `useValidatedParams`/`useValidatedQuery` React hooks, and prototype-pollution guards).
- Upgraded `watchAndGenerate()` with structured `[dex-router]` warnings (`EMFILE`/`ENOSPC` hints), clean `.stop()` / `AbortSignal` teardown, and `--no-watch` mode in `dexDev`.
- Updated all template `package.json` scripts to invoke the `dex` CLI directly (`dex start`, `dex build`, `dex start -p`) and added curated templates (`fullstack-typed-api`, `with-validation`, `with-auth`, `with-database`, `ssg`, `docker`).

## [v0.3.0] - 2026-11-24

### Added
- **Native Go CLI (`cli/`)**: Standalone sub-5ms Go binary (<8 MB) implementing `scaffold`, `sync`, `template`, `pie generate`, `update`, `versions`/`list`, `use`, `build`, `start [-p]`, `tag`, and `--version [-f]` with cross-platform builds (`linux`, `darwin`, `windows`) and `SHA256SUMS` release verification.
- **`dex template` & Git-Diff Deletion Tracking**: Added `dex template list`, `dex template cache list|clean`, and `dex template diff [tag]`, paired with `scripts/generate-template-diff.ts` (`dex-diff-<tag>.json`) to track both changed and deleted template files across releases.
- **ESM Code Splitting & Asset Cache Busting**: `dexBuildClient()` and `client:watch` bundle `core/bootstrap/web.tsx` with `--splitting --format esm` (`build/assets/client.js` and `build/assets/chunks/[name]-[hash].js`), and `dexBuild()` appends 8-character SHA-256 `?v=<hash>` query parameters to `/assets/client.js` and `/assets/styles.css` across `build/index.html` and prerendered SSG HTML.
- **SSG `<head>` Metadata & Router Context Injection**: `dexPrerender()` wraps SSG renders in `<RouterContext.Provider>` (`createStaticRouterState`) so router hooks and `<Link>` work during static prerendering, and injects `<title>`, `<meta name="description">`, Open Graph, and Twitter tags (`injectHeadMeta`) plus configured Google Fonts into `<head>`.
- **Subdomain Mounting & Canonical Redirects**: Added `subdomains` configuration in `dex.config.ts` with client-side URL normalization (`resolveSubdomainMount`, `toInternalPathname`, `toExternalPathname`, `toExternalHref`) in `@dex/router/client` and canonical `308` redirects in `dexSpaFallback()`.
- **Google Variable Fonts & Tailwind v4 `@theme`**: Added `@dex/server` `fonts` helpers (`buildGoogleFontsUrl`, `injectGoogleFonts`, `generateFontThemeCss`) and `dex.config.ts` `fonts` support for preconnect links, `:root` CSS variables, `.font-<key>` utility classes, and Tailwind v4 `@theme` output.
- **`<Link>` Validation & `RouterErrorBoundary`**: `<Link>` now validates required `to`/`href` destination props, blocks unsafe URL schemes (`hasUnsafeScheme`), enforces `noopener noreferrer` on `target="_blank"`, and `<FileRouter>` wraps routes and layouts in `RouterErrorBoundary` with automatic reset on navigation.
- **`@dex/pie` YAML OpenAPI & Idempotent Retry Safety**: `generateApi()` and the Go CLI `dex pie generate` support both JSON and YAML OpenAPI 3.x specs (with 50 MB size limits and prototype-safe parsing), while `@dex/pie` restricts default automatic retries to idempotent methods (`GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`).

### Security & Hardening
- Hardened `@dex/server` `dexAssetsRoute()` and `dexSpaFallback()` against null bytes, backslashes, encoded path traversal (`..`), invalid host headers (`trustProxy` / `allowedHosts`), and unsafe metadata URL schemes (`javascript:`, `data:`, `vbscript:`).
- Hardened Go CLI archive extraction, URL/repo/tag validation, YAML recursion limits, and `parseJSConfig` comment filtering.

### Fixed
- Synced `core/bootstrap/{dev,build,scripts,web}` entrypoints in `templates/starter/` and removed stale `scripts/` references.
- Awaited `findAvailablePort` in `core/runtime/app/index.ts` and `core/runtime/server/prod.ts` for reliable port fallback.

## [v0.2.5] - 2026-10-03

### Fixed
- Removed obsolete `scripts/` directory from the published SPA template (`templates/starter/`).
- Resolved the latest release tag properly in `cmdSync` instead of re-syncing the current `.dex/metadata.json` tag.

## [v0.2.4] - 2026-10-02

### Fixed
- Synced updated `dexBuild()` implementation into template packages and awaited `findAvailablePort` in template runtime entrypoints.

## [v0.2.3] - 2026-10-01

### Fixed
- Prevented recursive process loops in CLI/template execution by invoking `core/bootstrap/` entrypoints directly.
- Simplified `templates/starter/package.json` scripts to `dev`, `build`, and `start`.

## [v0.2.2] - 2026-09-28

### Fixed
- Embedded release tag version at compile time (`main.Version`) and aligned all workspace package versions.

## [v0.2.1] - 2026-09-25

### Added
- Multi-version CLI management (`dex update`, `dex versions`/`list`, `dex use`) with `~/.dex/versions/<tag>/dex` and `~/.dex/bin/dex` shim layout.
- Dedicated user-facing `@dex/pie` documentation and CLI command docs.
- CI unit test step (`bun test`).

## [v0.2.0] - 2026-09-21

### Added
- **`@dex/pie`**: Transformed Pie into a framework-agnostic typed route-tree HTTP client with `generateApi` OpenAPI codegen, `treatyPie` adapter, exponential-backoff retries, and lifecycle hooks.
- **`dex pie generate` CLI command**: Generates `core/api/generated.ts` from OpenAPI specs, wired to userland `lib/api.ts`.
- **`@dex/router` enhancements**: Concurrent route transitions (`useTransition`), intent prefetching on `<Link>`, deterministic route precedence sorting (`sortRoutesByPrecedence`), and unit test suite.
- **`@dex/server` enhancements**: Path-traversal hardening on `/assets/*` and SSG lookup, improved SPA fallback HTTP status handling, and `env.ts` / `port.ts` utilities.
- **`@dex/dev` enhancements**: Lazy `importPage` support in `dexPrerender()`.
- **Fumadocs documentation site**: Structured documentation site in `learn/dex-framework-docs/`.
