---
title: "Getting Started"
description: "Install the Dex CLI and create your first full-stack Dex application."
---

# Getting Started

This chapter takes you from an empty machine to a running Dex application in a few minutes.

## Prerequisites

Make sure Bun is installed on your machine before creating a project:

```bash
bun --version
```

If it is not installed yet, follow the instructions at [bun.sh](https://bun.sh) and then return here.

## Install the Dex CLI

The `dex` CLI is how you work with Dex from the terminal. It handles creating projects, running the local development server, adding capabilities, managing databases, building for production, and deploying.

### Linux and macOS

```bash
curl -fsSL https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.ps1 | iex
```

Check that the CLI is ready:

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

Open `http://localhost:7990` in your browser to see your application running.

## Reading Order

If you are new to Dex, reading these pages in order works best:

1. [What is Dex?](./what-is-dex): What Dex gives you and how a project is structured.
2. [Your First App](./your-first-app): Add pages, shared layouts, server data loaders, and an API endpoint step by step.
3. [How Dex Works](./how-dex-works): See how configuration, routing, rendering modes, and builds fit together.
