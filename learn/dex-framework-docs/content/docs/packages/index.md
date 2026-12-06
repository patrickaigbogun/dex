---
title: "Packages"
description: "Overview of all packages in the Dex framework monorepo."
---

# Packages

Dex is organized as a set of focused packages under `@dex/*`. Each package handles a distinct layer of the framework and can be imported directly when configuring, extending, or building your application.

| Package | Description | Reference |
|---|---|---|
| `@dex/core` | Configuration helpers, lifecycle servers (`createDevServer`, `createProdServer`), build runner, plugins, and logging | [Core](./core) |
| `@dex/router` | File-system route and layout generators, precedence sorting, and `<FileRouter />`, `<Link />`, hooks, and `<Head />` | [Router](./router) |
| `@dex/server` | HTTP helpers (`dexAssetsRoute`, `dexSpaFallback`), CSRF and compression middleware, renderer, and structured logger | [Server](./server) |
| `@dex/pie` | Typed proxy API client (`createPie`), OpenAPI code generator (`generateApi`), Elysia extraction, and retry/backoff logic | [Pie](./pie) |
| `@dex/validation` | Standard Schema v1 validation (`v.*` builders, `validate`, `safeValidate`) and Elysia validation middleware | [Validation](./validation) |
| `@dex/dev` | Development process supervisor, static pre-renderer, client/server bundler, and deploy artifact preparation | [Dev](./dev) |
| `@dex/shared` | Zero-dependency shared utilities for config loading, error formatting, URL/path safety, and lazy env resolution | [Shared](./shared) |
| `@dex/adapter-*` & `@dex/deploy-*` | Runtime backend adapters (db, auth, storage, mail, cache, queue) and deployment target adapters | [Adapters](./adapters) |
