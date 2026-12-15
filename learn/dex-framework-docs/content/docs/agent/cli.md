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
# Project
dex scaffold <dir> [--repo <owner/repo>] [--tag <tag|latest>] [--packages-repo <owner/repo>] [--packages-tag <tag|latest>] [--template <path>] [--template-url <url>] [--no-install] [--no-cache] [--fresh]
dex construct [--dry-run] [--no-install]
dex sync [--dry-run] [--repo <owner/repo>] [--tag <tag>] [--prerelease] [--force] [--no-install] [--no-cache] [--fresh]
dex template <list|cache|diff>

# Development and shipping
dex start [-p] [--no-watch]
dex build
dex deploy <vercel|netlify|cloudflare|railway|render|docker> [--dry-run] [--prod]

# Data and codegen
dex db generate
dex db migrate
dex db push
dex db studio
dex pie generate [spec-url-or-file] [--out <path>] [--prefix <prefix>] [--url <baseUrl>]

# Version control
dex tag <patch|minor|major> [--no-push]

# CLI and docs
dex self update [version] [--prerelease] [--force]
dex self list
dex self use <version>
dex self prune
dex saviour [topic]
dex -v
dex --version -f
```

## Notes for Agents

- Use `dex construct --dry-run` before reconciling changes in `config/` when you want to preview file and package changes first.
- Use `dex sync --dry-run` to check package-only upgrades before writing changes to disk; `dex sync` checks SHA-256 hashes to protect locally customized package files.
- Use `dex saviour <topic>` to verify commands and flags against the version of Dex installed in the environment.

## See Also

- [CLI Guide](../cli/): Full command walkthroughs
- [CLI Flags](../cli/flags): Exhaustive flag and environment variable table
- [Routing Guide](../routing/): Routing conventions and runtime hooks
