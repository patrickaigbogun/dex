---
title: "Mail"
description: "Send transactional emails over SMTP or HTTP APIs and offload delivery to a background queue."
---

# Mail

Transactional email usually starts simple, then turns into connection handling, TLS negotiation, and slow request handlers. `@dex/adapter-mail` gives you a built-in SMTP transport, an HTTP API transport, and a clean switch to send messages through a background queue.

## 1. Enable and construct

Enable `mail` in `config/adapters/index.ts`:

```ts
import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
  mail: true,
})
```

Run `dex construct` to create `config/adapters/mail.ts` and add `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `MAIL_FROM` to `.env.example`.

## 2. Sending over SMTP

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

Send an email from any server route or service:

```ts
await mailer.send({
  to: 'ada@example.com',
  subject: 'Welcome to Dex',
  html: '<p>Your account is ready.</p>',
  text: 'Your account is ready.',
})
```

Port `465` uses implicit TLS automatically. Other ports upgrade via `STARTTLS` whenever the mail server advertises support.

## 3. Sending over an HTTP API

If your project uses an HTTP email provider instead of SMTP, switch `transport` to `'http'`:

```ts
export const mailer = createMailer({
  transport: 'http',
  url: process.env.MAIL_API_URL,
  apiKey: process.env.MAIL_API_KEY,
  from: process.env.MAIL_FROM,
})
```

When a provider expects a specific JSON shape or custom headers, pass `formatPayload`, `authHeader`, or `authPrefix` in the options object.

## 4. Queueing email delivery

Waiting on an external mail server inside a user-facing HTTP request slows down your response and couples availability to your email provider. You can pass a `queue` adapter into `createMailer` and enqueue messages instead:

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

// Hand off delivery to the background queue
await mailer.send(
  { to: 'ada@example.com', subject: 'Receipt', text: 'Paid in full.' },
  { queue: true }
)
```

In your background worker, register a processor on the `'mail'` queue that calls `mailer.send(job.data)` without `{ queue: true }`.

## Next

Set up caching and background job processing in [Cache and Queues](./cache-and-queues).
