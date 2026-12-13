---
title: "Shared"
description: "API reference for @dex/shared zero-dependency helpers for config loading, error formatting, path/URL safety, and environment resolution."
---

# Shared API Reference (`@dex/shared`)

`@dex/shared` is a zero-dependency package containing internal utilities shared across `@dex/core`, `@dex/router`, `@dex/server`, `@dex/dev`, and Dex adapters.

## Exports

```ts
import {
  lazyEnv,
  resolveValueOrEnv,
  DEX_DOCS_BASE_URL,
  formatDexError,
  missingPeerDepError,
  loadConfigFile,
  hasUnsafeUrlScheme,
  isSafeHttpUrl,
  assertSafeRelativePath,
  type DexErrorOptions,
  type LoadConfigOptions,
  type LoadedConfigFile,
} from '@dex/shared'
```

## Environment Resolution

### `lazyEnv(key)`

Reads an environment variable lazily at call time from `Bun.env` (falling back to `process.env`), returning `string | undefined`.

### `resolveValueOrEnv(value, envKey)`

Resolves a configuration value passed directly as a string or getter function `() => string | undefined`, falling back to `lazyEnv(envKey)` when the value is `undefined` or an empty string `''`.

```ts
import { resolveValueOrEnv } from '@dex/shared'

const dbUrl = resolveValueOrEnv(config.url, 'DATABASE_URL')
```

## Error Formatting

### `formatDexError(opts: DexErrorOptions)`

Constructs a standard `Error` formatted with optional `Fix:` and `Docs:` lines and an optional `cause` (`DEX_DOCS_BASE_URL` defaults to `'https://framework.dexx.systems/docs'`).

```ts
import { formatDexError } from '@dex/shared'

throw formatDexError({
  message: 'Missing session secret.',
  fix: 'Set BETTER_AUTH_SECRET in your .env file.',
  docsPath: '/adapters/auth',
})
```

### `missingPeerDepError(pkgName, feature)`

Returns a `formatDexError` instance stating which optional dependency is missing and instructing the user to run `dex construct` or `bun add <pkgName>`.

## Config Loading

### `loadConfigFile<T>(rootDir, candidates, opts?)`

Iterates through candidate paths relative to `rootDir` and loads the first matching file:

- `.json` files are parsed with `JSON.parse`.
- `.ts`, `.js`, `.mjs`, and `.cjs` modules are dynamically imported with a cache-busting query parameter and unwrapped from `default`, `dexConfig`, `config`, or `adaptersConfig`.
- Returns `{ path, config }` for the first match, `null` if no candidate file exists, or throws via `formatDexError` if loading or parsing fails.

```ts
import { loadConfigFile } from '@dex/shared'

const loaded = await loadConfigFile(process.cwd(), [
  'config/core/index.ts',
  'config/core/index.js',
  'config/core/index.mjs',
  'config/core/index.json',
])
```

## URL and Path Safety

### `hasUnsafeUrlScheme(raw)`

Strips leading and embedded C0 control characters and whitespace, then returns `true` for dangerous schemes (`javascript:`, `data:`, `vbscript:`) and protocol-relative or backslash bypass prefixes (`//`, `/\`, `\/`, `\\`).

### `isSafeHttpUrl(raw)`

Returns `true` for safe relative paths (excluding control characters and bypass prefixes) or explicit `http:` / `https:` URLs.

### `assertSafeRelativePath(baseDir, relPath)`

Validates that `relPath` is a non-empty relative path without null bytes, backslashes, leading `/`, or `..` segments, and confirms the resolved path stays inside `baseDir`. Returns the resolved absolute path or throws an `Error`.

```ts
import { assertSafeRelativePath } from '@dex/shared'

const target = assertSafeRelativePath('/app/uploads', 'avatars/user-1.png')
```
