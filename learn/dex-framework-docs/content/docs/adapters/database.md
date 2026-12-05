---
title: "Database"
description: "Set up SQLite, PostgreSQL, or MySQL with @dex/adapter-db and dex db commands."
---

# Database

`@dex/adapter-db` gives you one consistent way to connect to SQLite, PostgreSQL, or MySQL, run typed queries, and manage schema migrations through the Dex CLI.

## 1. Enable and construct

Start by enabling `db` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: true,
})
```

Then run `dex construct`:

```bash
dex construct
```

Dex installs the database packages for your project, creates `config/adapters/db.ts` and `drizzle.config.ts`, and adds `DATABASE_URL=file:./dex.db` to `.env.example`.

## 2. Configure your connection

Open `config/adapters/db.ts` to choose your driver, connection URL, and schema path:

```ts
import type { DexAdaptersConfig } from '@dex/core'

export default {
  driver: 'sqlite', // 'sqlite' | 'postgres' | 'mysql'
  url: () => process.env.DATABASE_URL,
  schema: './db/schema.ts',
} satisfies DexAdaptersConfig['db']
```

Passing `url` as a getter function `() => process.env.DATABASE_URL` ensures Dex only reads the environment variable when a query actually runs, rather than when the module is first imported. If you omit `driver`, Dex infers it automatically from `DATABASE_URL` (`postgres://`, `postgresql://`, `mysql://`, or a SQLite file path).

## 3. Define a schema and shared client

Define your tables in `db/schema.ts`:

```ts
import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core'

export const posts = sqliteTable('posts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
})
```

Then create a shared adapter instance in `db/index.ts`:

```ts
import { createDbAdapter } from '@dex/adapter-db'
import * as schema from './schema'

export const dbAdapter = createDbAdapter({
  driver: 'sqlite',
  url: () => process.env.DATABASE_URL,
  schema,
})

export async function getDb() {
  return await dbAdapter.getDrizzle()
}
```

You can call `getDb()` inside API routes or page `loader()` functions to read and write records:

```ts
const db = await getDb()
const allPosts = await db.select().from(posts)
```

The adapter also gives you lifecycle and health helpers when you need them: `await dbAdapter.ping()` checks connectivity, `dbAdapter.getClient()` returns the underlying driver client, and `await dbAdapter.close()` closes connections cleanly during shutdown.

## 4. Manage migrations with `dex db`

You do not need to remember separate migration binaries. Dex exposes your database workflow directly under `dex db`:

```bash
dex db generate   # Generate SQL migration files into ./drizzle
dex db migrate    # Apply pending migrations to your database
dex db push       # Push schema changes directly while iterating locally
dex db studio     # Open the visual database browser
```

Any extra flags you pass after a `dex db` subcommand are forwarded straight to the underlying migration runner (`drizzle-kit`).

## Next

Add user accounts and route protection in [Authentication](./auth).
