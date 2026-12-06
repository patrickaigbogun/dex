---
title: "Validation"
description: "API reference for @dex/validation schema builders, synchronous validators, and Elysia validation middleware."
---

# Validation API Reference (`@dex/validation`)

`@dex/validation` provides a lightweight schema builder (`v`) compatible with Standard Schema v1 and Zod-like interfaces, runtime validation helpers (`validate`, `safeValidate`, `validateBody`), and Elysia middleware (`dexValidate`, `dexValidationErrorHandler`).

## Exports

```ts
import {
  v,
  validate,
  safeValidate,
  validateParams,
  validateQuery,
  validateBody,
  normalizeQueryInput,
  dexValidate,
  dexValidationErrorHandler,
  ValidationError,
  type ValidationIssue,
  type ValidationResult,
  type StandardSchemaV1,
  type ZodLikeSchema,
  type DexSchema,
  type Schema,
  type Infer,
  type ObjectOutput,
  type StringOptions,
  type NumberOptions,
  type DexValidatedData,
} from '@dex/validation'
```

## Schema Builders (`v`)

Every schema created with `v.*` implements `StandardSchemaV1`, `safeParse`, `parse`, `.optional()`, and `.default(value)`:

```ts
import { v, type Infer } from '@dex/validation'

const CreateUserSchema = v.object({
  name: v.string({ min: 2, max: 80 }),
  email: v.string({ pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }),
  role: v.enum(['member', 'admin']).default('member'),
  age: v.number({ min: 13, int: true }).optional(),
  tags: v.array(v.string()).default([]),
  marketingOptIn: v.boolean().default(false),
})

type CreateUserInput = Infer<typeof CreateUserSchema>
```

### Available Builders

- `v.string(opts?: { min?: number; max?: number; pattern?: RegExp })`: Validates strings, length bounds, and optional regex pattern.
- `v.number(opts?: { min?: number; max?: number; int?: boolean })`: Validates finite numbers (rejecting `NaN` and `Infinity`), optional integer check, and `min`/`max` bounds.
- `v.boolean()`: Validates boolean values.
- `v.enum(values)`: Validates against a fixed tuple of allowed string or number literals.
- `v.array(itemSchema)`: Validates arrays and collects indexed issue paths (`[index, ...issue.path]`).
- `v.object(shape)`: Validates plain objects, maps field issues to `[key, ...issue.path]`, and strips `__proto__`, `constructor`, and `prototype` keys.
- `v.coerce.number(opts?)`: Coerces trimmed numeric strings to numbers before applying `NumberOptions`.
- `v.coerce.boolean()`: Coerces `'true'`/`'1'`/`1` to `true` and `'false'`/`'0'`/`0` to `false`.

### Schema Modifiers

- `.optional()`: Allows `undefined` and widens the output type with `| undefined`.
- `.default(value)`: Substitutes `value` when input is `undefined` (object and array defaults are cloned via `structuredClone`).

## Runtime Validation Helpers

`safeValidate`, `validate`, `validateParams`, `validateQuery`, and `validateBody` accept any `v.*` schema, Standard Schema v1 schema (Valibot, ArkType, Zod v4), or Zod-like schema (`safeParse` or `parse`).

### `safeValidate(schema, input)`

Validates synchronously without throwing and returns a `ValidationResult<T>`:

```ts
const result = safeValidate(CreateUserSchema, payload)
if (!result.ok) {
  console.log(result.issues) // Array<{ path: (string | number)[]; message: string }>
} else {
  console.log(result.data)
}
```

### `validate(schema, input)`

Validates `input` and returns the typed value, or throws `ValidationError` (`status = 422`, `issues: ValidationIssue[]`) on failure.

### `validateBody(schema, body)`, `validateParams(schema, params)`, `validateQuery(schema, input)`

- `validateBody(schema, body)`: Validates a request body against `schema` and throws `ValidationError` on failure.
- `validateParams(schema, params)`: Validates route params (defaulting `undefined` to `{}`).
- `validateQuery(schema, urlOrSearchParams)`: Normalizes a `URL`, `URLSearchParams`, URL/query string, or plain object via `normalizeQueryInput` before validating.

## Elysia Middleware

### `dexValidate({ params?, query?, body? })`

Scoped Elysia plugin that validates `params`, `query`, and `body` (supporting async Standard Schema validators), attaches `validated` to the handler context, and returns HTTP `422` `{ error: 'Validation failed', issues }` when validation fails:

```ts
import { Elysia } from 'elysia'
import { dexValidate, v } from '@dex/validation'

const app = new Elysia().use(
  dexValidate({
    params: v.object({ id: v.string({ min: 1 }) }),
    query: v.object({ limit: v.coerce.number({ int: true, min: 1, max: 100 }).default(20) }),
    body: v.object({ title: v.string({ min: 1 }) }),
  }),
).post('/items/:id', ({ validated }) => {
  return {
    id: validated.params.id,
    limit: validated.query.limit,
    title: validated.body.title,
  }
})
```

### `dexValidationErrorHandler()`

Global Elysia `.onError({ as: 'global' }, ...)` plugin that converts both `ValidationError` and Elysia's native `VALIDATION` errors into consistent HTTP `422` `{ error: 'Validation failed', issues }` JSON responses (while preserving `500` for response-schema validation failures).

```ts
import { Elysia } from 'elysia'
import { dexValidationErrorHandler } from '@dex/validation'

const app = new Elysia().use(dexValidationErrorHandler())
```
