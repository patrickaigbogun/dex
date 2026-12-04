---
title: "Getting Started"
description: "Install the Dex CLI, verify Bun, and create your first full-stack Dex application."
---

# Getting Started

This section walks you from a fresh machine to a running Dex application in a few minutes.

## Prerequisites

Dex runs on [Bun](https://bun.sh). Make sure Bun is installed before creating a project:

```bash
bun --version
```

## Install the Dex CLI

The `dex` CLI handles scaffolding, development servers, production builds, adapter setup, database migrations, and deployments.

### Linux and macOS

```bash
curl -fsSL https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.ps1 | iex
```

Verify the installation:

```bash
dex --version
```

## Create a Project

Scaffold a new application and start the development server:

```bash
dex scaffold my-app
cd my-app
dex start
```

Open `http://localhost:7990` in your browser to see your app running.

## Reading Order

1. [What is Dex?](./what-is-dex) — What Dex gives you and when to use it.
2. [Your First App](./your-first-app) — Add pages, layouts, data loaders, and API endpoints step by step.
3. [How Dex Works](./how-dex-works) — Understand how your project folders, configs, and builds fit together.
