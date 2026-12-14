# Dex Framework Roadmap: v0.5, v0.6, and v0.7

> **Goal:** Deliver full-stack foundations in v0.5, production runtime and deployment maturity in v0.6, and cross-platform apps, ecosystem integrations, and managed observability in v0.7.

## v0.5 Summary Checklist
- [x] **Native Go CLI:** Zero-dependency single-binary CLI with cross-platform builds and full command parity
- [x] **Core Unit & Integration Tests:** Automated test suites across all framework packages and the Go CLI
- [x] **Benchmarking Suite & Performance Baselines:** Automated benchmarks with CI regression gates across routing, prerendering, bundling, server throughput, file watching, and CLI latency
- [x] **Deployments & Vercel Compatibility:** Vercel Build Output API v3 support, multi-provider deployment configuration, and official Docker support
- [x] **Developer Experience, Validation & Templates:** Built-in Standard Schema validation, improved file watching, and curated starter templates
- [x] **Core Modularity & Composable Architecture:** Config-driven package composition, declarative project installation, safe package-only syncing, version pruning, and plugin lifecycle hooks
- [x] **Error Handling & Stability:** Explicit error reporting across the framework and CLI, native React 19 rendering, and retirement of the legacy TypeScript CLI
- [x] **Watcher Performance & CI Quality:** Persistent route caching, file watcher memory optimization, coverage reporting, and published CI performance baselines

---

## Completed Foundation: v0.3.0

### Native Go CLI
- [x] Build zero-dependency Go CLI with single-binary distribution and cross-platform releases with checksum verification
- [x] Full feature parity with the TypeScript CLI
- [x] Seamless installation and multi-version management

### Core Testing & CI Infrastructure
- [x] Unit test suite for the router covering route matching, segment parsing, precedence sorting, client navigation, and route generation
- [x] Integration tests for the server covering SPA fallback, SSG serving, static asset safety, head metadata, Google Fonts, and subdomain redirects
- [x] Automated test suites for the typed API client and CLI packages
- [x] Continuous integration running all TypeScript tests, typechecks, and Go tests on every push

---

## Phase A: Performance & Benchmarking

### Benchmarking Suite
- [x] Route generation and manifest throughput across large page counts
- [x] Route matching latency across mixed static, dynamic, and catch-all routes
- [x] SSG prerender throughput with head metadata and Google Fonts
- [x] Client bundle and lazy chunk size budgets
- [x] Server throughput and tail latency for SPA, SSG, and static assets
- [x] File watcher memory usage and reload latency
- [x] Dev reload SSE scaling across concurrent clients
- [x] CLI startup and codegen latency
- [x] Automated CI regression gates against stored performance baselines

### Performance Optimization
- [x] Reduce CLI startup latency with a native Go binary
- [x] Optimize route matching for large route sets with static and prefix indexing
- [x] Profile and reduce memory footprint of the file watcher
- [x] Persistent route cache to avoid full directory rescans on every watch trigger

---

## Phase B: Deployment & Production Readiness

### Cloud Providers
- [x] Vercel Build Output API v3 adapter emitting static assets, prerendered pages, serverless API functions, and routing rules
- [x] Automated end-to-end Vercel deployment contract tests running in CI
- [x] Deployment configuration generators for Netlify, Cloudflare, Railway, Render, and Docker
- [x] Unified `dex deploy` command across Go and TypeScript CLIs
- [x] Automatic generation of example environment configuration

### Docker Support
- [x] Official multi-stage Docker setup with non-root runtime user, layer caching, and health checks
- [x] Docker Compose setup for both development and production
- [x] Container best-practices documentation and starter template

---

## Phase C: Developer Experience, Validation & Templates

### Built-in Validation System
- [x] Standard Schema v1 and Zod-compatible validation package with a zero-dependency schema builder
- [x] Type-safe helpers for route params, query strings, request bodies, server middleware, and React hooks
- [x] Validation examples across starter templates

### File Watcher Improvements
- [x] Structured error logging with actionable hints when system watcher limits are hit
- [x] Non-watching dev mode for CI and headless environments
- [x] Clean watcher teardown and abort handling

### Curated Starter Templates
- [x] Docker container starter
- [x] Full-stack typed API starter
- [x] End-to-end validation starter
- [x] SQLite database starter
- [x] Signed token authentication starter
- [x] Static-first SSG starter with OpenGraph metadata, Google Fonts, and client islands

---

## Phase D: Core Modularity & Composable Architecture

> **Goal:** Move internal framework plumbing out of userland into a composable core package driven by declarative configuration, keeping project packages clean and upgradeable.

### Config-as-Composition
- [x] Replace userland bootstrap and runtime boilerplate with a managed core package and hidden generated artifacts
- [x] Split declarative framework configuration with backward compatibility for legacy single-file configs
- [x] Declarative `dex install` reconciler that installs enabled packages and scaffolds missing starter files without overwriting user code
- [x] Safe package-only upgrades in `dex sync` with dry-run support, checksum verification, and opt-in template diff syncing
- [x] Checksum-verified CLI self-updates and inactive version pruning
- [x] Clear package boundaries supporting API-only apps, frontend-only apps, and full-stack apps
- [x] Lightweight plugin lifecycle hooks for generation, build, and server customization

---

## v0.5.x: Full-Stack Foundations

> **Goal:** Complete the core full-stack feature set before moving to `v0.6`.

### Shipped in v0.5.1 – v0.5.8
- [x] **Configuration & Build Pipeline, v0.5.1:** Full support for split configuration across the CLI and runtime, custom build output directories, automatic public environment variable injection in production builds, and seamless SSG hydration.
- [x] **Navigation, UI Conventions & Error Handling, v0.5.2:** Built-in loading, error, and not-found page conventions, active link states, declarative redirects, dynamic head metadata, automatic scroll restoration, and a development error overlay.
- [x] **Deployment Providers, v0.5.3:** Updated Docker, Railway, Render, Netlify, and Cloudflare deployment configurations for the `v0.5` project layout.
- [x] **CLI Release Channels & Speed, v0.5.4:** Support for `latest` and `prerelease` GitHub release channels, faster concurrent package downloads, atomic version switching, and streamlined scaffolding.
- [x] **Template Refresh, v0.5.5:** Updated all curated starter templates to the `v0.5` modular configuration layout and aligned rendering strategy options with supported modes.
- [x] **Server Rendering & Caching, v0.5.6:** Full support for Server-Side Rendering, Incremental Static Regeneration, and Partial Prerendering.
- [x] **Error Handling & Stability, v0.5.7:** Replaced silent fallbacks across the framework and CLI with explicit error reporting, moved Partial Prerendering and client routing onto native React 19 APIs, and retired the legacy TypeScript CLI.
- [x] **Watcher Performance & CI Quality, v0.5.8:** Added persistent route caching, switched the file watcher to recursive watching with lower memory overhead, and enabled automated coverage reporting and published performance baselines in CI.

---

## v0.6: Bun-Native Runtime, Full-Stack Adapters & Docs

> **Goal:** Modernize core internals onto native Bun and Elysia APIs, ship first-class full-stack adapters and expanded plugin hooks, add unified logging, and follow up with a full documentation overhaul.

### Runtime, Security & Adapters
- [x] **Bun-Native & Elysia-Native Internals, v0.6.0 – v0.6.1:** Adopted in-process `Bun.build` bundling and compilation, AST-based server-only loader stripping, `Bun.HTMLRewriter`, native Elysia SSE streaming, native Standard Schema validation, React 19 metadata hoisting, and in-process dev watchers.
- [x] **Security, Compression & API Ergonomics, v0.6.2:** Built-in CSRF protection, native cookie helpers in loaders and middleware, Zstd and Gzip response compression, browser-to-terminal dev console forwarding, declarative Elysia macros, Web Standard handler mounting, and automatic OpenAPI generation feeding directly into the typed API client.
- [x] **Full-Stack Adapters, v0.6.3:** Modular adapter architecture with dedicated adapter configuration and `dex construct`, first-class Drizzle ORM with `dex db` commands, Better Auth integration, S3, local filesystem, and browser storage, SMTP and HTTP email, Redis caching, and BullMQ-backed queues.
- [x] **Full-Codebase Hardening, v0.6.4 – v0.6.5:** Hardened CSRF double-submit verification, wired dev console forwarding, extended compression to responses, fixed SMTP `STARTTLS` and timeouts, hardened Go CLI symlink and redirect safety, fixed boolean flag parsing and `dex db` flag passthrough, repaired release packaging, and fixed curated templates.
- [x] **Shared Core Utilities, v0.6.6:** Extracted duplicated config loading, lazy environment resolution, formatted error reporting, and path and URL safety helpers into a single zero-dependency shared package used across core packages and adapters.
- [x] **Modular Deploy Adapters, v0.6.7:** Split deployment targets for Vercel, Docker, Cloudflare, Netlify, Railway, and Render into opt-in deploy adapter packages with dedicated deploy configuration.

### Built-in Logging & Observability: v0.6.8
- [x] Unified logging across terminal output and top-level rotating log files with an explicit application logger API, request correlation IDs, outgoing fetch and application console capture, and structured JSON output for production.

### Documentation Redesign & Guides: v0.6.9
- [x] Launch the official site at `framework.dexx.systems` with documentation at `framework.dexx.systems/docs` and update all framework error links to point to it.
- [x] Rewrite documentation from a human-first, usage-focused perspective rather than exposing internal framework implementation details.
- [x] Fix sidebar ordering so readers can follow a natural linear progression from Getting Started through Deployment and Reference while still jumping directly to any topic.
- [x] Add `dex saviour` to the Go CLI with embedded, version-matched documentation, direct webpage links, version footnotes, and an online docs refresh command.

### Hardening, Verification & Deployment Maturity: v0.6.10 to v0.6.14
- [x] **Security & Reliability Hardening, v0.6.10:** Full-codebase security and reliability hardening across server rendering, routing, storage, authentication, mail, caching, queues, and CLI safety.
- [x] **Execution Test Suites, v0.6.11:** Real execution test suites covering TCP servers, structured configuration parsing, compiler diagnostics, and runtime bundle execution.
- [x] **Vercel Native Bun Runtime, v0.6.12:** Native Bun runtime support for Vercel deployments with server-side rendering, API routes, runtime CSRF protection, and structured JSON stdout logging.
- [x] **Static Deployment Guardrails, v0.6.13:** Explicit static deployment guardrails for Cloudflare and Netlify with clear CLI warnings for unsupported server-rendered routes, API routes, and browser-incompatible runtime APIs.
- [x] **Modular Configuration & Hosted Installer, v0.6.14:** Strict modular configuration standardization with legacy fallback removal, hosted installer scripts with smart Bun version management and isolated runtime support, and default runtime telemetry opt-out.

---

## v0.7: Dex Registry, Cross-Platform Apps & Ecosystem

> **Goal:** Launch the official Dex package and template registry, expand Dex into lightweight native desktop and mobile builds, deepen official framework integrations across open-source tools, and add optional managed observability for serverless deployments.

### Upcoming Milestones
- [ ] **Official Dex Registry:** Fast edge-hosted registry at `shelf.dexx.systems` delivering verified CLI binaries, core packages, adapters, and starter templates with automated release publishing and future support for community packages.
- [ ] **Cross-Platform Application Builds:** Cross-platform application builds starting with desktop apps and expanding to mobile, focused on a lightweight native toolchain rather than heavy runtime wrappers.
- [ ] **Ecosystem Integrations:** First-class ecosystem integrations and official framework support across key open-source tools.
- [ ] **Managed Serverless Observability:** Optional managed observability and external log ingestion for serverless deployments with ephemeral filesystems.

---

## Near Future: v0.8+

> **Goal:** Layer higher-level automation and developer workflows on top of the stabilized web, desktop, and mobile platform surface.

- [ ] **Built-in CI/CD Workflows & Runner Strategies:** Config-driven workflow generation across GitHub Actions, GitLab CI, and self-hosted runners supporting parallel job execution, staggered build stages, automated database migrations, target-aware deployments, and cross-platform release matrices.

---

## Ongoing

### Code Quality & Maintenance
- [x] Maintain changelog entries for package and CLI releases
- [ ] Keep roadmap synchronized with GitHub milestones and issues
