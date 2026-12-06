---
title: "The Right Layer for Abstractions"
description: "Why Dex's capabilities sit at the layer they do, and why defensive defaults still matter."
---

# The Right Layer for Abstractions

Every framework has a hundred ways it could solve things like email, storage, queues, caching, or API calls. To understand why Dex shapes them the way it does, it helps to look at the pattern behind them rather than any single feature.

## How abstractions usually go wrong

As a real application grows, the same quiet patterns start showing up everywhere. An onboarding flow, a forgot-password flow, a billing notification, and a file upload all share unglamorous problems that rarely show up in tutorials. Most developers accept writing the same careful glue code over and over as simply part of the job.

When you try to clean that up, two common traps appear:

1. **Scattered abstractions**: You abstract a helper wherever a repetition first shows up. Soon you have abstractions meant to avoid duplication that are themselves duplicated across different parts of the codebase.
2. **The do-everything abstraction**: You gather all those helpers together and merge them into one system. At small scale it works. As real workflows get more complex, the abstraction tries to take on too many responsibilities at once. It becomes like trying to build a car that can also turn into a robot or a helicopter. Naturally, it breaks down under its own weight.

## Growing and trimming

The useful lesson from hitting both traps is learning **which layer** an abstraction actually belongs at.

An abstraction works when it sits deep enough to save you from repeating tedious, error-prone code, yet narrow enough that it never gets in your way or claims responsibilities it should not own. When building a garden, you are both growing and trimming, grafting and downsizing, until the shape holds.

Most of those trimmed, well-placed abstractions made their way into Dex as adapters and core capabilities. They give you an extensible way to build real services without forcing you into a rigid, heavy framework, and without leaving you to hand-roll the same bulletproof plumbing on every project.

## Defensive by default

Dex is written by a defensive-style programmer.

In an era where AI writes a lot of code quickly, defensive engineering can look old-fashioned at first glance. In practice, it matters more than ever. Moving fast only stays calm when the ground underneath you is steady.

That is why Dex bakes careful handling into its defaults: typed boundaries, retries and backoff where networks can fail, safe request defaults, clear errors instead of silent fallbacks, and clean separation between local work and production. You should not have to remember every edge case on every feature you ship. The framework holds that baseline for you, so both you and your agents can focus on the product you are actually building.
