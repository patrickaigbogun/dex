---
title: "Scaffold"
description: "Create a new Dex workspace with dex scaffold, choose release channels, and prepare project dependencies."
---

# Scaffold a New Project

Starting a Dex project happens in one command from the terminal, giving both humans and agents a clean, predictable starting point:

```bash
dex scaffold my-app
```

## What `dex scaffold` Does

1. Creates the target directory and confirms it is empty before writing files.
2. Downloads and verifies the template archive checksum (`SHA256SUMS`) from GitHub Releases, or reads from your local cache or `--template` path.
3. Extracts the project layout containing `config/core/`, `web/`, `routes/api/`, and `lib/api.ts`. Dex generates the HTML shell automatically, so templates include `web/public/` only for user static assets (such as `favicon.ico`, `robots.txt`, and images) rather than a boilerplate `web/public/index.html`.
4. Fetches the matching framework packages and records version metadata in `.dex/metadata.json`.
5. Installs project dependencies automatically unless `--no-install` is passed.

## Useful Options

| Flag | Description |
|---|---|
| `--tag <tag\|latest>` | Scaffold from a specific release tag (defaults to `latest`) |
| `--prerelease` | Use the latest prerelease channel instead of stable |
| `--template <path>` | Scaffold from a local `.tgz` template archive |
| `--template-url <url>` | Download a template `.tgz` from a custom URL |
| `--repo <owner/repo>` | Override the GitHub repository used for templates |
| `--no-install` | Skip installing dependencies after scaffolding |
| `--no-cache`, `--fresh` | Bypass the local template cache |

## Next Steps After Scaffolding

Move into your new directory and start the development server:

```bash
cd my-app
dex start
```

From there, you can enable adapters in `config/adapters/index.ts` and reconcile `config/` with `dex construct`, place `<title>`, `<meta>`, `<link>`, and `<script>` tags in `web/layouts/global.tsx` and page `metadata`, or explore the full terminal surface in [Commands](./commands).
