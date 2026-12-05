---
title: "The Dex Mentality"
description: "Simplicity, conceptual integrity, owning your code, and using the CLI as the front door to Dex."
---

# The Dex Mentality

Most frameworks ask you to learn dozens of concepts before you can build anything comfortably. Dex tries to move in the opposite direction. It is built around a few steady ideas that stay true whether your project is one page or a full application.

## Simplicity

There should be one clear way to do a thing.

When a framework offers five overlapping ways to solve the same problem, every decision costs energy. You spend time debating conventions, teams drift into different styles, and agents have to guess which pattern your repository expects.

Dex prefers one focused pattern per problem. Fewer forks in the road mean less fatigue when reading code and fewer surprises when changing it.

## Hold the whole thing in your head

A good system can handle real complexity without forcing you to carry all of that complexity at once.

In software design, this is called **conceptual integrity**, paired with **progressive disclosure**. At any given time, you should be able to list the main parts of Dex from memory: your CLI, your pages and routes, your server and typed API client, your adapters, and your deployment target. From that simple map, you can work your way down into the specifics only when you actually need them, without losing quality along the way.

Modularity and composability are how Dex keeps that map clean. Each piece has one clear boundary, so adding or changing one part does not force you to relearn the rest.

## You own the code

Dex does not hide the framework behind a wall of opaque dependencies. The code that powers your project lives inside your repository where you can read it, trace it, and adjust it when your application needs something specific.

You do not have to fight a black box or wait on upstream workarounds just to make a small change to how your project behaves.

## Take what you need, build the rest

Dex does not force you into a single starting size. You can scaffold a lean project with only pages and routes, or you can start with every adapter wired in from day one.

Take what you need, and if there is something Dex does not have, have your agent build it for you. The best examples of how to do it already exist in your codebase (a quick nod to shadcn, though the author of Dex has never used it).

## The CLI is the front door

The CLI is not an afterthought or a one-time project generator. It is a core part of how you work with Dex.

The goal is for you to be able to interact with Dex purely through the CLI, from creating a project and adding capabilities to managing database changes, reading version-matched docs, and building for production:

```bash
# Start a new project
dex scaffold my-app

# Add capabilities when you need them
dex construct

# Run your local environment
dex start

# Browse version-matched docs in your terminal
dex saviour

# Build for production
dex build
```

When the entire workflow runs through one steady command surface, it stays repeatable for you and straightforward for your agents.

## Keep the abstraction

Dex taps into well-supported ecosystems so your favorite libraries work naturally, without asking you to live inside the wiring underneath.

Day to day, you think in Dex's own terms: pages, routes, APIs, adapters, logs, and builds. The underlying tools are there doing the heavy lifting, and the code is right in your repo if you ever want to look deeper, but Dex carries that weight so you do not have to.
