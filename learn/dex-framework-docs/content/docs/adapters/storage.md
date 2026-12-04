---
title: "Storage"
description: "Store files with S3 via Bun.S3Client, local filesystem storage, and typed browser storage helpers."
---

# Storage

`@dex/adapter-storage` provides one consistent interface for **S3-compatible object storage** and **local filesystem storage**, plus a typed helper for browser `localStorage` and `sessionStorage`.

## 1. Enable and Construct

Enable `storage` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  storage: true,
})
```

Run `dex construct` to scaffold `config/adapters/storage.ts` and add `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` to `.env.example`.

## 2. Server Storage (`s3` and `fs`)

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

For local development or single-server deployments, switch to the `fs` driver without changing any calling code:

```ts
export const storage = createStorageAdapter({
  driver: 'fs',
  rootDir: './uploads',
})
```

The `fs` driver enforces strict path containment so keys containing traversal segments (`..`) or symlink escapes are rejected.

### Storage Operations

Every `DexStorage` driver supports:

```ts
// Upload text, binary data, ArrayBuffer, or Blob
await storage.put('avatars/user-1.png', fileBytes, {
  contentType: 'image/png',
})

// Check existence and read
if (await storage.exists('avatars/user-1.png')) {
  const bytes = await storage.get('avatars/user-1.png')
}

// Read UTF-8 text directly
const json = await storage.getText('exports/report.json')

// List keys by prefix
const files = await storage.list('avatars/')

// Delete an object
await storage.delete('avatars/user-1.png')

// Generate a presigned URL (S3 driver)
const uploadUrl = storage.presign?.('avatars/user-1.png', {
  method: 'PUT',
  expiresIn: 300,
  contentType: 'image/png',
})
```

## 3. Browser Storage (`createBrowserStorage`)

On the client, use `createBrowserStorage` for typed JSON persistence with key prefixing and optional TTL expiration:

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
