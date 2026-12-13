---
title: "Prologue"
description: "Get your feet wet with Dex in five minutes: install the CLI, create a project, add a page and an API route, wire an adapter, and run a build."
---

# Prologue

Let's get a working project on your machine right away so you can feel how Dex behaves in practice.

## 1. Install the CLI

On macOS or Linux:

```bash
curl -fsSL https://framework.dexx.systems/install.sh | bash
```

On Windows (PowerShell):

```powershell
irm https://framework.dexx.systems/install.ps1 | iex
```

The installer checks for a supported Bun version and can optionally install a Dex-isolated Bun runtime without affecting other projects.

Check that `dex` is available:

```bash
dex -v
```

## 2. Create a project and start it

Scaffold a new project and boot the local environment:

```bash
dex scaffold my-app
cd my-app
dex start
```

Open `http://localhost:7990`. Your pages, layouts, and API routes are live and watching for changes.

## 3. Add a page with server data

Create `web/pages/notes.tsx`:

```tsx
import { Head, useLoaderData } from '@dex/router/client'

export const metadata = { renderStrategy: 'ssr' }

export async function loader() {
  return {
    notes: [
      { id: 1, title: 'First note' },
      { id: 2, title: 'Second note' },
    ],
  }
}

export default function NotesPage() {
  const { notes } = useLoaderData<{ notes: Array<{ id: number; title: string }> }>()

  return (
    <main>
      <Head>
        <title>Notes</title>
      </Head>
      <h1>Notes</h1>
      <ul>
        {notes.map((note) => (
          <li key={note.id}>{note.title}</li>
        ))}
      </ul>
    </main>
  )
}
```

Visit `http://localhost:7990/notes`. The route is picked up automatically from the file path, data loads on the server, and the page updates on save.

## 4. Add an API endpoint

Open `routes/api/index.ts` and add a route:

```ts
import { Elysia } from 'elysia'

export const apiRoutes = new Elysia()
  .get('/health', () => ({ ok: true }))
  .get('/notes', () => ({
    notes: [
      { id: 1, title: 'First note' },
      { id: 2, title: 'Second note' },
    ],
  }))
```

Verify it from your terminal:

```bash
curl http://localhost:7990/api/notes
```

## 5. Add a capability when you need it

Enable an adapter in `config/adapters/index.ts` (for example, a database):

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: true,
})
```

Then let the CLI wire the config files and environment variables for you:

```bash
dex construct
```

## 6. Build for production

Package your client assets and standalone server binary into `build/`:

```bash
dex build
```

Run the production server locally to see the exact output you will deploy:

```bash
dex start -p
```

From here, continue into the **[CLI](../cli/)** chapter to see the full command surface, or jump straight to **[Routing](../routing/)**, **[APIs](../apis/)**, or **[Adapters](../adapters/)**.
