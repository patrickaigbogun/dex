---
title: "Database (Drizzle ORM)"
description: "Set up SQLite, PostgreSQL, or MySQL with @dex/adapter-db, Drizzle ORM, and dex db commands."
---

# Database (Drizzle ORM)

`@dex/adapter-db` pairs Bun's native SQLite and SQL drivers with Drizzle ORM and integrates directly with `dex construct` and `dex db`.

## 1. Enable and Construct

Enable `db` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  db: true,
})
```

Run `dex construct`:

```bash
dex construct
```

This installs `drizzle-orm` and `drizzle-kit`, creates `config/adapters/db.ts` and `drizzle.config.ts`, and adds `DATABASE_URL=file:./dex.db` to `.env.example`.

## 2. Configure Your Connection

Customize `config/adapters/db.ts` for SQLite, PostgreSQL, or MySQL:

```ts
import type { DexAdaptersConfig } from '@dex/core'

export default {
  driver: 'sqlite', // 'sqlite' | 'postgres' | 'mysql'
  url: () => process.env.DATABASE_URL,
  schema: './db/schema.ts',
} satisfies DexAdaptersConfig['db']
```

`url` accepts a getter function `() => process.env.DATABASE_URL` so environment variables are resolved only when queries run. If you omit `driver`, Dex infers it automatically from `DATABASE_URL` (`postgres://`, `postgresql://`, `mysql://`, or SQLite file paths).

## 3. Define a Drizzle Schema and Client

Create `db/schema.ts`:

```ts
import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core'

export const posts = sqliteTable('posts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
})
```

Create a shared adapter in `db/index.ts`:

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

Use `getDb()` inside Elysia API routes or page `loader()` functions:

```ts
const db = await getDb()
const allPosts = await db.select().from(posts)
```

You can also run health checks with `await dbAdapter.ping()`, access the raw Bun driver via `dbAdapter.getClient()`, and close connections gracefully with `await dbAdapter.close()`.

## 4. Manage Migrations with `dex db`

Dex wraps Drizzle Kit commands directly in the CLI:

```bash
dex db generate   # Generate SQL migrations into ./drizzle
dex db migrate    # Apply migrations to your database
dex db push       # Push schema changes directly during rapid iteration
dex db studio     # Open Drizzle Studio in your browser
```

Any extra flags you pass after the subcommand are forwarded straight to `drizzle-kit`.

## Next

Add user accounts and route protection in [Authentication](./auth).
