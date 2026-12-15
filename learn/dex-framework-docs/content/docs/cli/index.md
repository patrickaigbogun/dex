---
title: "CLI"
description: "Install and use the Dex CLI to scaffold, build, configure capabilities, manage databases, browse docs, and deploy from the terminal."
---

# CLI

The `dex` CLI is a core part of Dex, not an optional helper around the edges. It is built so both humans and agents can work with a Dex project purely from the terminal: scaffolding new apps, adding capabilities with `dex construct`, running the local server with `dex start`, managing database schemas with `dex db`, reading version-matched docs with `dex saviour`, and compiling builds with `dex build`.

Having one predictable command surface keeps day-to-day work straightforward for you and reliable for your agents.

## Installation

### Linux and macOS

```bash
curl -fsSL https://framework.dexx.systems/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://framework.dexx.systems/install.ps1 | iex
```

The installer checks for a supported Bun version and can optionally install a Dex-isolated Bun runtime without affecting other projects.

## Core Workflow

From creating a project to shipping it, the entire lifecycle runs through the terminal:

```bash
dex scaffold my-app        # Create a new project
cd my-app
dex start                  # Start the dev server and file watchers
dex construct              # Reconcile config/, packages, adapters, and deploy targets
dex db push                # Push schema changes to your database
dex saviour                # Browse version-matched docs in your terminal
dex build                  # Compile client assets and build/server
dex start -p               # Run the compiled production server
dex deploy docker          # Prepare deployment files for your target
```

## Command Groups

The CLI is organized into five groups by responsibility:

- **Project**: `dex scaffold`, `dex construct`, `dex sync`, `dex template`
- **Development and Shipping**: `dex start`, `dex build`, `dex deploy`
- **Data and Codegen**: `dex db`, `dex pie`
- **Version Control**: `dex tag`
- **CLI and Docs**: `dex self <update|list|use|prune>`, `dex saviour`

## Guides in This Section

1. [Scaffold](./scaffold): Create new projects from official, cached, or local templates.
2. [Commands](./commands): Complete reference for project, development, data, version control, and CLI commands.
3. [Flags](./flags): Command-line options, environment variables, and precedence rules.
