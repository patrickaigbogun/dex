---
title: "Cli"
description: "Agent reference for the dex CLI commands, workflows, and source locations."
---

# `dex` CLI (Agent Reference)

The `dex` CLI is a compiled Go binary distributed through GitHub Releases. It manages project scaffolding, package installation and syncing, adapter construction, database migrations, local documentation via `dex saviour`, builds, and deployments.

## Source Locations

- Go CLI entrypoint and commands: `cli/`
- Core project config helpers: `framework/packages/core/src/config.ts`

## Core Commands

```bash
# Project creation and package management
dex scaffold <dir> [--repo <owner/repo>] [--tag <tag|latest>] [--packages-repo <owner/repo>] [--packages-tag <tag|latest>] [--template <path>] [--template-url <url>] [--no-install] [--no-cache] [--fresh]
dex install [--packages <list>] [--tag <tag>] [--no-install]
dex construct [--dry-run] [--no-install]
dex sync [--dry-run] [--include-template] [--interactive] [--repo <owner/repo>] [--tag <tag>] [--force] [--no-cache] [--fresh]

# Database workflows (forwarded to Drizzle Kit)
dex db generate
dex db migrate
dex db push
dex db studio

# Development, build, and deployment
dex start [-p] [--no-watch]
dex build
dex deploy <vercel|netlify|cloudflare|railway|render|docker> [--dry-run] [--prod]

# Typed API client generation
dex pie generate [spec-url-or-file] [--out <path>] [--prefix <prefix>] [--url <baseUrl>]

# Templates, versions, and terminal docs
dex template <list|cache|diff>
dex update [version] [--prerelease] [--force]
dex versions
dex list
dex use <version>
dex prune
dex tag <patch|minor|major>
dex saviour [topic]
dex -v
dex --version -f
```

## Notes for Agents

- Use `dex construct --dry-run` before enabling new adapters or deploy targets when you want to preview file changes first.
- Use `dex sync --dry-run` to check package updates before writing changes to disk.
- Use `dex saviour <topic>` to verify commands and flags against the version of Dex installed in the environment.

## See Also

- [CLI Guide](../cli/): Full command walkthroughs
- [CLI Flags](../reference/cli-flags): Exhaustive flag and environment variable table
- [Router Guide](../router/): Routing conventions and runtime hooks
