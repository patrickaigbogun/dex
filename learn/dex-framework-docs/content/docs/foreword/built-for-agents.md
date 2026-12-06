---
title: "Built for Agents and Their Human Companion"
description: "The practical reasons a Dex codebase stays clear, low-noise, and dependable for coding agents and humans alike."
---

# Built for Agents and Their Human Companion

Dex is the framework for agents and their human companion.

On the surface, it might look like just another web framework. Under the surface, several deliberate choices make a Dex codebase much easier for coding agents to read, reason about, and modify safely alongside you.

## 1. One way to do one thing

When there is one clear way to do a task, there is one way it can go wrong and one way to fix it when it does. Agents do not waste turns guessing between competing patterns or mixing styles from different versions of the framework.

## 2. A CLI-driven workflow

Everything in Dex runs through the CLI, including browsing documentation with `dex saviour`:

```bash
dex saviour
```

Relying on a clean CLI instead of a sprawling MCP tool surface keeps token usage low and avoids giving agents extra room to hallucinate tool arguments or outdated APIs.

## 3. Code in your repo, not locked in dependencies

With traditional frameworks, agents constantly hit walls inside `node_modules`: code they cannot easily inspect, cannot safely edit, and have to guess around. In Dex, the framework code lives right inside your repository. Your agent can read the exact implementation and adapt it cleanly to your setup when needed.

## 4. Clear, inspectable updates

Updates in Dex are transparent and interactive. Because changes are clear and visible against your current files, both you and your agent can make informed decisions based on the actual state of your codebase instead of blindly upgrading and hoping nothing breaks.

## 5. Version-matched docs

Documentation stays close to the version of Dex you are actually running, written in plain language that matches the code in your repo. Agents spend less time reconciling stale blog posts with what is installed on disk.

## 6. A clean way out

No framework can anticipate every edge case. When an agent runs into something a framework did not plan for, its instinct is to rewrite core behavior until things work, which quietly breaks future updates.

Because Dex lets you plug in custom functionality as your own adapter packages following the exact patterns already in your codebase, your agent has a clean escape hatch. You get the custom behavior you need without turning your core into an unmaintainable fork.

## 7. Loud, actionable errors

Silent fallbacks are one of the fastest ways to make an agent spin in circles. When something is misconfigured or fails to render, Dex stops loudly and tells you what broke and how to fix it. That turns multi-turn debugging into a single direct fix.

## 8. Predictable folder conventions

Agents spend real context just searching for where files live. Because every Dex project puts pages, layouts, API routes, configuration, and logs in the same obvious places, an agent can orient itself immediately:

```text
my-app/
  config/       # Project and adapter settings
  web/pages/    # File-based pages
  web/layouts/  # Shared layouts
  routes/api/   # Backend API endpoints
  logs/         # Application and request logs
```

## 9. Observable runtime state in one place

Agents cannot see your screen unless you paste it to them. With structured logs written to a top-level `logs/` folder, request IDs attached to requests, and browser logs forwarded during local development, your agent can inspect what actually happened at runtime instead of guessing from static files alone.
