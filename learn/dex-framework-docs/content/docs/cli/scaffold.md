---
title: "Scaffold"
description: "Create a new Dex workspace with dex scaffold, configure release channels, and install dependencies."
---

# Scaffold a New Project

Create a new Dex project with `dex scaffold`:

```bash
dex scaffold my-app
```

## What `dex scaffold` Does

1. Creates the target directory and verifies it is empty.
2. Downloads and verifies the template archive checksum (`SHA256SUMS`) from GitHub Releases, or uses a local cache / `--template` path.
3. Extracts the project skeleton with `config/core/`, `web/`, `routes/api/`, and `lib/api.ts`.
4. Downloads the matching framework packages and records version metadata in `.dex/metadata.json`.
5. Runs `bun install` automatically unless `--no-install` is passed.

## Useful Options

| Flag | Description |
|---|---|
| `--tag <tag\|latest>` | Scaffold from a specific release tag (defaults to `latest`) |
| `--prerelease` | Use the latest prerelease channel instead of stable |
| `--template <path>` | Scaffold from a local `.tgz` template archive |
| `--template-url <url>` | Download a template `.tgz` from a custom URL |
| `--repo <owner/repo>` | Override the GitHub repository for templates |
| `--no-install` | Skip running `bun install` after scaffolding |
| `--no-cache`, `--fresh` | Bypass the local template cache |

## Next Steps After Scaffolding

```bash
cd my-app
dex start
```

Continue to [Commands](./commands) for the full CLI command reference.
