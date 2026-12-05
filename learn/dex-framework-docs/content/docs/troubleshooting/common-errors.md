---
title: "Common Errors"
description: "Solutions for common runtime, router, and TypeScript errors in Dex."
---

# Common Errors

Most everyday issues in a Dex project come down to a busy port, a missing generated file, or a route export mismatch. Here is how to diagnose and fix each one.

## Port Already in Use

```text
Error: Port 7990 is already in use
```

Another process is listening on port `7990`. You can pass a different port for the current command:

```bash
PORT=7991 dex start
```

If you want to change the default port for the project, update `port` in `config/core/server.ts`.

## `<Link>` Prop Validation Errors

```text
Error: Invalid prop supplied to <Link>
```

`<Link>` expects a valid string `to` prop pointing to a route path along with its children:

```tsx
import { Link } from '@dex/router/client'

export function Nav() {
  return <Link to="/about">About</Link>
}
```

Check that `to` is not `undefined` or an object when constructing dynamic links.

## Route Runtime Errors and `RouterErrorBoundary`

When a component throws during rendering, Dex catches the failure inside `RouterErrorBoundary` and displays a fallback error view instead of crashing the whole page.

In development (`dex start`), check your terminal or the browser error overlay for the stack trace and file location. In production (`dex start -p`), inspect `logs/dex.log` to see the recorded error without exposing details to visitors.

## Routes Not Generated

```text
Error: No pages found
```

Check these three things in order:

1. Confirm your page files live inside `web/pages/` (or the `pagesDir` configured in `config/core/router.ts`).
2. Make sure route files use the `.tsx` extension and are not prefixed with `_` (Dex ignores files and folders starting with `_`).
3. Regenerate routes manually and restart the dev server:

```bash
bunx dex-router generate
dex start
```

## Module Not Found

```text
Error: Cannot find module '@dex/server'
```

Install project dependencies from the root of your Dex app:

```bash
bun install
```

If the missing module belongs to an optional adapter such as Drizzle or Better Auth, make sure the adapter is enabled in `config/adapters/index.ts` and run:

```bash
dex construct
```

## TypeScript Errors on Route Imports

```text
Error: Type 'X' is not assignable to type 'Y'
```

When you add, rename, or move pages, your editor's TypeScript server can occasionally hold onto an older generated manifest. Regenerate the route types and restart your TypeScript server:

```bash
bunx dex-router generate
```
