---
title: "CLI"
description: "Install and use the native Dex CLI to scaffold, build, configure adapters, manage databases, and deploy."
---

# CLI

The `dex` CLI is a standalone native binary that manages every stage of your project lifecycle: scaffolding, package reconciliation, adapter setup, database workflows, OpenAPI client generation, production builds, and deployments.

## Installation

### Linux and macOS

```bash
curl -fsSL https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.ps1 | iex
```

## Core Workflow

```bash
dex scaffold my-app        # Create a new project
cd my-app
dex start                  # Start dev server and watchers
dex construct              # Install and wire enabled adapters and deploy targets
dex db push                # Push Drizzle schema changes to your database
dex build                  # Compile production assets and build/server
dex start -p               # Run the compiled production server
dex deploy docker          # Prepare deployment files for your platform
```

## Guides in This Section

1. [Scaffold](./scaffold) — Create new projects from official, cached, or local templates.
2. [Commands](./commands) — Complete reference for `construct`, `db`, `sync`, `pie`, `deploy`, `saviour`, and version management.
