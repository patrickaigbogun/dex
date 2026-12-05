---
title: "Static Generation"
description: "Pre-render Dex pages into static HTML files at build time."
---

# Static Site Generation

Not every page needs to be rendered on the fly for each visitor. Marketing pages, documentation, and blog posts often stay the same between deployments. With Static Site Generation (`ssg`), Dex renders those pages to HTML once during `dex build`, so your server can hand them straight to the browser.

## Choosing Static Generation

You can enable static generation for your entire app or for individual pages.

### Global Default

To pre-render all pages by default, set `renderStrategy: 'ssg'` in `config/core/build.ts`:

```ts
import { defineBuildConfig } from '@dex/core'

export default defineBuildConfig({
  renderStrategy: 'ssg',
  outDir: 'build',
})
```

### Per-Page Override

If your app defaults to another strategy, you can opt individual pages into `ssg` by exporting `metadata` from the page file. You can also include title, description, and Open Graph tags right alongside it:

```tsx
// web/pages/blog/[slug].tsx
import type { Metadata } from '@dex/router'

export const metadata: Metadata = {
  renderStrategy: 'ssg',
  title: 'Blog Post',
  description: 'A pre-rendered blog post',
  ogImage: 'https://example.com/og.png',
}

export default function BlogPost() {
  return <article>Pre-rendered content</article>
}
```

## What Happens During `dex build`

When you run `dex build`, Dex finds every route configured with `renderStrategy: 'ssg'` and renders it ahead of time:

1. Each page is rendered to HTML with its `<head>` metadata and any configured fonts from `config/core/server.ts`.
2. The generated HTML files are written into `build/__ssg/` and copied to matching route paths such as `build/<route>/index.html`.
3. When you run `dex start -p` in production, Dex automatically checks for and serves the pre-rendered HTML when a visitor requests that route.

## See Also

- [Build Process](../core-concepts/build-process): Everything `dex build` produces in `build/`.
- [Production Build](../deployment/production-build): Running and deploying the compiled output.
- [Recipes Index](./index): Browse the rest of the recipes.
