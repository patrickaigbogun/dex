---
title: "Build Issues"
description: "Solutions for compilation, styling, and bundling failures during dex build."
---

# Build Failures

When `dex build` fails or produces unexpected output, the cause is usually either a broken page export, missing styles, or leftover files in your project.

## Syntax or Export Errors in a Page

```text
SyntaxError: Unexpected token '}'
```

Run `dex start` first to get a clearer view of where the syntax or type error lives, then verify that your `.tsx` page file has valid JSX and a default component export:

```tsx
export default function Page() {
  return <main>Hello</main>
}
```

## Missing Framework or Package Modules

```text
Error: Cannot find module '@dex/router'
```

Make sure dependencies are installed before running `dex build`:

```bash
bun install
```

If you recently pulled changes or changed adapter settings in `config/adapters/index.ts`, run `dex construct` to install any newly enabled packages.

## Styles Not Appearing After Build

If your page renders without styles after `dex build`:

1. Confirm your stylesheet exists at `web/styles/index.css`.
2. Check that your global layout or entry imports the stylesheet (`import '../styles/index.css'`).
3. Run `dex build` again so the compiled stylesheet is written to `build/assets/styles.css`.

## Build Output Is Larger Than Expected

If `build/` grows larger than you expect:

- Check `web/public/` for uncompressed images, videos, or archives that are copied directly into the output.
- Audit your `package.json` for large client-side libraries that can be moved to server-only API routes or loaders.
- Remember that `dex build` minifies client bundles and stylesheets by default, so large increases usually come from assets or third-party dependencies.

## Port Conflict When Starting the Built App

```text
Error: Address already in use :::7990
```

Another server is already running on port `7990`. Start your production build on another port:

```bash
PORT=7991 dex start -p
```

Or find and stop the process holding port `7990`:

```bash
lsof -i :7990
kill -9 <PID>
```
