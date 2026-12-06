---
title: "Overture"
description: "Dex is a meta-framework for building software for the web, made for agents and their human companion."
---

# Welcome to Dex

Dex is a meta-framework, which means it gives you an easier way to do a thing. In the case of Dex, that thing happens to be building software.

At the current stage of maturity Dex is at, software for the web is all you are able to build with Dex.

Dex achieves this by tapping into well-supported ecosystems like Bun, React, and Elysia, so all your favorite libraries and tools are naturally supported. At the same time, it abstracts away the complexity of setting up and maintaining a codebase that is a joy to use, for humans and agents alike.

If you have experience in any of Nuxt 4, React, Next.js App Router, or Laravel 10-12, you will find many of the best parts of those frameworks in Dex. Understandably, this is shaped by the author's own experience picking the parts of those frameworks that felt good to work with. Even so, once you begin using Dex, you will likely miss very little from them.

Welcome to Dex. The framework for agents and their human companion.

## Where to begin

Start from the top and move through in order:

1. **[Foreword](./foreword/)**: Why Dex is shaped the way it is, how it thinks about abstractions, and why it works well for humans and agents alike.
2. **[Prologue](./prologue/)**: A quick step-by-step walkthrough to install Dex, start a project, add a page and API route, and run a build.
3. **[CLI](./cli/)**: The CLI is at the heart of Dex. The goal is for you to interact with Dex purely through the CLI, from creating projects and adding features to shaping and managing your codebase.
4. **[Conventions](./conventions/)**: Where files live, how loading, error, and not-found screens work, and how layouts wrap your pages.
5. **[Routing](./routing/)**: File-based pages, dynamic paths, layouts, client navigation, and subdomains.
6. **[Rendering](./rendering/)**: Choosing between SPA, SSG, SSR, ISR, and PPR, and loading server data into your pages.
7. **[SEO](./seo/)**: Page metadata, `<Head />`, Open Graph and Twitter tags, canonical URLs, and static prerendering for search engines.
8. **[APIs](./apis/)**: Writing backend endpoints, validating input, and calling them safely with the typed API client.
9. **[Config](./config/)**: Organizing project, adapter, deployment, and environment settings.
10. **[Adapters](./adapters/)**: Adding a database, authentication, file storage, email, caching, and background jobs when you need them.
11. **[Logging](./logging/)**: Structured application and request logs written to one predictable place.
12. **[Security](./security/)**: The surfaces Dex gives you to build secure web applications.
13. **[The Developer Experience](./developer-experience/)**: How local development, watching, live reload, and browser log forwarding work.
14. **[Deployment](./deployment/)**: Packaging your app and putting it live.
15. **[Packages](./packages/)**: Reference pages for each individual Dex package.

## Reading docs from your terminal

You can browse version-matched documentation directly from your terminal without leaving your editor:

```bash
dex saviour
```
