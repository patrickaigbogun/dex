# Validation (`@dex/validation`)

Zero-dependency Standard Schema v1 and Zod-compatible validation for server routes and React clients.

## Schema Builders (`v.*`)

```ts
import { v, validate, safeValidate, dexValidate } from '@dex/validation'

const UserInput = v.object({
  email: v.string().email(),
  age: v.number().int().min(18).optional(),
  role: v.enum(['user', 'admin']).default('user'),
})
```

Supports `v.*`, Standard Schema v1 (`Valibot`, `ArkType`, `Zod v4`), and Zod-like (`safeParse` / `parse`) schemas interchangeably.

## Elysia Integration

```ts
import { Elysia } from 'elysia'
import { dexValidate, dexValidationErrorHandler } from '@dex/validation'

const app = new Elysia()
  .use(dexValidationErrorHandler())
  .use(dexValidate({ body: UserInput }))
  .post('/users', ({ body }) => ({ created: body }))
```

Failed validations throw `ValidationError` (HTTP `422`) with structured `{ path, message }[]` issues.

## React Client Hooks (`@dex/validation/client`)

```tsx
import { useValidatedParams, useValidatedQuery } from '@dex/validation/client'

const res = useValidatedQuery(v.object({ page: v.coerce.number().default(1) }))
```
