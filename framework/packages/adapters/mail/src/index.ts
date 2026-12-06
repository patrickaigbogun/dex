import { createHttpMailTransport, type HttpMailConfig } from "./http.ts";
import { createSmtpTransport, type SmtpMailConfig } from "./smtp.ts";
import type {
  DexMailer,
  DexMailMessage,
  DexMailProvider,
  DexMailQueue,
  DexMailResult,
  MailSendOptions,
} from "./types.ts";

export {
  createHttpMailTransport,
  type HttpMailConfig,
  type MailFetch,
} from "./http.ts";
export {
  buildSmtpMessage,
  createSmtpTransport,
  dotStuffSmtpBody,
  extractEmailAddress,
  normalizeRecipients,
  type BuiltSmtpMessage,
  type SmtpMailConfig,
} from "./smtp.ts";
export type {
  DexMailAttachment,
  DexMailer,
  DexMailMessage,
  DexMailProvider,
  DexMailQueue,
  DexMailResult,
  MailSendOptions,
} from "./types.ts";

export interface MailerSharedConfig {
  from?: string;
  queue?: DexMailQueue;
  queueName?: string;
  jobName?: string;
}

export type MailerConfig =
  | ({ transport: "smtp" } & SmtpMailConfig & MailerSharedConfig)
  | ({ transport: "http" } & HttpMailConfig & MailerSharedConfig)
  | ({ provider: DexMailProvider } & MailerSharedConfig);

function resolveProvider(cfg: MailerConfig): DexMailProvider {
  if ("provider" in cfg && cfg.provider) {
    return cfg.provider;
  }
  if ("transport" in cfg) {
    if (cfg.transport === "smtp") {
      return createSmtpTransport(cfg);
    }
    if (cfg.transport === "http") {
      return createHttpMailTransport(cfg);
    }
  }
  throw new Error(
    `Unsupported mail transport "${String((cfg as { transport?: unknown }).transport)}"`,
  );
}

/**
 * Creates a DexMailer backed by SMTP, a generic HTTP mail API, or a custom provider,
 * with optional queue delegation via mailer.send(msg, { queue: true }).
 */
export function createMailer(cfg: MailerConfig): DexMailer {
  const provider = resolveProvider(cfg);
  const defaultQueueName = cfg.queueName ?? "mail";
  const defaultJobName = cfg.jobName ?? "send";

  return {
    async send(
      msg: DexMailMessage,
      opts?: MailSendOptions,
    ): Promise<DexMailResult> {
      const normalizedMsg: DexMailMessage = {
        ...msg,
        ...(msg.from === undefined && cfg.from !== undefined
          ? { from: cfg.from }
          : {}),
      };

      if (opts?.queue) {
        if (!cfg.queue) {
          throw new Error(
            "Cannot queue mail: no queue adapter configured on mailer",
          );
        }
        const enqueued = await cfg.queue.enqueue(
          opts.queueName ?? defaultQueueName,
          opts.jobName ?? defaultJobName,
          normalizedMsg,
        );
        if (
          enqueued &&
          typeof enqueued === "object" &&
          "id" in enqueued &&
          typeof (enqueued as { id?: unknown }).id === "string"
        ) {
          return { id: (enqueued as { id: string }).id, queued: true };
        }
        return { queued: true };
      }

      return await provider.send(normalizedMsg);
    },
  };
}
