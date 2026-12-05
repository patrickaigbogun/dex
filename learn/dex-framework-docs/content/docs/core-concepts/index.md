---
title: "Core Concepts"
description: "A short course on the mentality behind Dex, how it thinks about abstractions, and why it works well for both humans and agents."
---

# Core Concepts

Before learning every command or file convention in Dex, it helps to understand how Dex thinks.

Like Go, Dex is easier to work with when you adopt the mentality behind it rather than memorizing syntax. Once the core ideas sit comfortably in your head, the rest of the framework feels predictable. You stop guessing where things go or why a feature behaves the way it does.

This section is written like a short course. Read the first three chapters in order to build the mental model, then continue into the everyday mechanics of a Dex project.

## The mentality

1. **[The Dex Mentality](./the-dex-mentality)**: Simplicity, holding the whole framework in your head, owning the code in your repo, and using the CLI as the front door.
2. **[The Right Layer for Abstractions](./the-right-layer)**: How Dex avoids both scattered helpers and overbuilt do-everything systems, and why defensive defaults matter.
3. **[Built for Agents and Their Human Companion](./built-for-agents)**: The concrete reasons a Dex codebase stays clear and dependable when humans and agents work in it together.

## Everyday mechanics

Once the mentality is clear, these chapters walk through the shape of a Dex project:

- **[File-Based Routing](./file-based-routing)**: How your folder structure defines the URLs of your application.
- **[Pages and Layouts](./pages-and-layouts)**: Composing shared chrome, loading data, and choosing how pages render.
- **[Configuration](./configuration)**: Where project settings live and how they stay organized.
- **[Build Process](./build-process)**: Turning your source code into a standalone production build.
- **[Development vs Production](./dev-vs-prod)**: What changes between local work and a live deployment.
