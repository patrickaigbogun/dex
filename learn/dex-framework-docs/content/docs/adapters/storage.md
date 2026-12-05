---
title: "Storage"
description: "Store files in S3-compatible object storage or on the local filesystem, and persist typed values in the browser."
---

# Storage

Files tend to live in one place during local development and another in production. `@dex/adapter-storage` gives you one server API for both S3-compatible object storage and the local filesystem, along with a typed helper for browser storage.

## 1. Enable and construct

Enable `storage` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  storage: true,
})
```

Run `dex construct` to scaffold `config/adapters/storage.ts` and add `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` to `.env.example`.

## 2. Server storage (`s3` and `fs`)

Create a storage instance with `createStorageAdapter`:

```ts
import { createStorageAdapter } from '@dex/adapter-storage'

// S3-compatible storage (AWS S3, Cloudflare R2, MinIO)
export const storage = createStorageAdapter({
  driver: 's3',
  bucket: process.env.S3_BUCKET,
  endpoint: process.env.S3_ENDPOINT,
  accessKeyId: process.env.S3_ACCESS_KEY_ID,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  region: process.env.S3_REGION,
})
```

For local development or single-server setups, switch `driver` to `'fs'` without touching any of the code that reads or writes files:

```ts
export const storage = createStorageAdapter({
  driver: 'fs',
  rootDir: './uploads',
})
```

The `fs` driver keeps all reads and writes confined to `rootDir`, rejecting keys that contain traversal segments (`..`) or follow symlinks outside that directory.

### Common storage operations

Every `DexStorage` driver supports the same set of operations:

```ts
// Upload text, binary data, ArrayBuffer, or Blob
await storage.put('avatars/user-1.png', fileBytes, {
  contentType: 'image/png',
})

// Check existence and read bytes
if (await storage.exists('avatars/user-1.png')) {
  const bytes = await storage.get('avatars/user-1.png')
}

// Read UTF-8 text directly
const json = await storage.getText('exports/report.json')

// List keys by prefix
const files = await storage.list('avatars/')

// Delete an object
await storage.delete('avatars/user-1.png')

// Generate a presigned URL (when supported by the driver)
const uploadUrl = storage.presign?.('avatars/user-1.png', {
  method: 'PUT',
  expiresIn: 300,
  contentType: 'image/png',
})
```

## 3. Browser storage (`createBrowserStorage`)

When you need to persist small pieces of client state across reloads or tabs, `createBrowserStorage` wraps `localStorage` and `sessionStorage` with JSON serialization, key prefixing, and optional expiration:

```ts
import { createBrowserStorage } from '@dex/adapter-storage'

const prefs = createBrowserStorage({
  area: 'local', // 'local' | 'session'
  prefix: 'myapp:',
})

prefs.set('theme', { mode: 'dark' }, { ttlMs: 1000 * 60 * 60 * 24 })
const theme = prefs.get<{ mode: string }>('theme')
prefs.has('theme')
prefs.keys()
prefs.delete('theme')
```

## Next

Send transactional emails in [Mail](./mail).
