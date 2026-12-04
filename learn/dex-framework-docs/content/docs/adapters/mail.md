---
title: "Mail"
description: "Send transactional emails over SMTP or HTTP APIs and optionally offload delivery to a background queue."
---

# Mail

`@dex/adapter-mail` includes a zero-dependency **SMTP** transport with `STARTTLS`/TLS support, a generic **HTTP** transport for providers like Resend, Postmark, or SendGrid, and optional queue delegation.

## 1. Enable and Construct

Enable `mail` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  mail: true,
})
```

Run `dex construct` to scaffold `config/adapters/mail.ts` and add `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `MAIL_FROM` to `.env.example`.

## 2. SMTP Transport

Create a mailer with `createMailer`:

```ts
import { createMailer } from '@dex/adapter-mail'

export const mailer = createMailer({
  transport: 'smtp',
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT ?? 587),
  user: process.env.SMTP_USER,
  pass: process.env.SMTP_PASS,
  from: process.env.MAIL_FROM,
})
```

Send an email anywhere on the server:

```ts
await mailer.send({
  to: 'ada@example.com',
  subject: 'Welcome to Dex',
  html: '<p>Your account is ready.</p>',
  text: 'Your account is ready.',
})
```

Port `465` uses implicit TLS automatically; other ports upgrade via `STARTTLS` when advertised by the mail server.

## 3. HTTP Mail Transport

To send through an HTTP email API, switch `transport` to `'http'`:

```ts
export const mailer = createMailer({
  transport: 'http',
  url: process.env.MAIL_API_URL,
  apiKey: process.env.MAIL_API_KEY,
  from: process.env.MAIL_FROM,
})
```

Use `formatPayload` if your provider expects custom JSON fields, or `authHeader` / `authPrefix` to customize authentication headers.

## 4. Queueing Email Delivery

Pass a `queue` adapter to `createMailer`, then pass `{ queue: true }` when sending so requests return immediately without waiting for SMTP or HTTP round-trips:

```ts
import { createMailer } from '@dex/adapter-mail'
import { queue } from './queue'

export const mailer = createMailer({
  transport: 'smtp',
  from: process.env.MAIL_FROM,
  queue,
  queueName: 'mail',
  jobName: 'send',
})

// Enqueue instead of sending synchronously
await mailer.send(
  { to: 'ada@example.com', subject: 'Receipt', text: 'Paid in full.' },
  { queue: true }
)
```

In your background worker, register a processor on the `'mail'` queue to call `mailer.send(job.data)` without `{ queue: true }`.

## Next

Set up Redis caching and BullMQ job processing in [Cache and Queues](./cache-and-queues).
