---
title: "Overview"
description: "Writing principles and organization guidelines for the Dex documentation."
---

# Documentation Guidelines

Good documentation helps a reader go from zero context to a working application without having to guess what happens next. These guidelines keep every page in the Dex docs clear, honest, and easy to follow.

## Core Principles

1. **Start from the reader's goal.**
   Each page should begin with what a feature does, why someone would reach for it, and what they can build with it. Save exhaustive option tables for the reference pages.

2. **Organize by learning stage.**
   Readers move naturally from orientation to practice to reference:
   - Getting Started ([Getting Started](../getting-started/))
   - Core Concepts ([Core Concepts](../core-concepts/))
   - Feature Guides ([Router](../router/), [Server](../server/), [Dev](../dev/), [CLI](../cli/), [Pie](../pie/), [Adapters](../adapters/))
   - Recipes ([Recipes](../recipes/))
   - Deployment ([Deployment](../deployment/))
   - Reference ([Reference](../reference/))
   - Troubleshooting ([Troubleshooting](../troubleshooting/))

3. **Give every page one job.**
   A guide walks through a workflow. A concept page builds a mental model. A recipe solves one concrete task. A reference page lists exact options, defaults, and signatures. Keeping those roles separate prevents pages from feeling scattered.

4. **Assume the reader knows programming, not Dex.**
   Define Dex terms the first time they appear. Show where files live, what commands run, and what files are generated rather than treating conventions as obvious.

5. **Document behavior completely.**
   Do not stop at the happy path. Explain defaults, precedence rules (such as CLI flags overriding config files), common failure modes, and edge cases.

6. **Show complete, runnable examples.**
   Whenever a page answers "how do I do X in Dex?", include a small, realistic example the reader can adapt right away.

7. **Keep the abstraction consistent.**
   Speak in Dex's own terms: pages, layouts, routes, loaders, adapters, config files, and builds. Mention underlying tools only when the reader genuinely needs to configure or debug them.

## Writing Tone

Aim for a calm, unhurried, conversational voice. Write directly to the reader, explain one idea at a time, and let clear examples carry the weight instead of marketing adjectives.
