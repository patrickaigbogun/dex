---
title: "Core Concepts"
description: "Foundational concepts in Dex: routing, pages and layouts, rendering strategies, configuration, and builds."
---

# Core Concepts

These guides explain the core building blocks you use in every Dex application.

## Reading Order

1. [File-Based Routing](./file-based-routing) — How `web/pages/` maps directly to URLs, dynamic parameters, and special UI files.
2. [Pages and Layouts](./pages-and-layouts) — Exporting page components, layouts, server `loader()` functions, and React 19 `<Head />` metadata.
3. [Configuration](./configuration) — Organizing `config/core/`, `config/adapters/`, and `config/deploy/`.
4. [Build Process](./build-process) — What `dex build` produces, from code-split assets and pre-rendered HTML to `build/server`.
5. [Dev vs Production](./dev-vs-prod) — How `dex start` and `dex start -p` behave across environments.
