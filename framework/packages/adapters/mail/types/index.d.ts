import { type HttpMailConfig } from "./http.ts";
import { type SmtpMailConfig } from "./smtp.ts";
import type { DexMailer, DexMailProvider, DexMailQueue } from "./types.ts";
export { createHttpMailTransport, type HttpMailConfig, type MailFetch, } from "./http.ts";
export { buildSmtpMessage, createSmtpTransport, dotStuffSmtpBody, extractEmailAddress, normalizeRecipients, type BuiltSmtpMessage, type SmtpMailConfig, } from "./smtp.ts";
export type { DexMailAttachment, DexMailer, DexMailMessage, DexMailProvider, DexMailQueue, DexMailResult, MailSendOptions, } from "./types.ts";
export interface MailerSharedConfig {
    from?: string;
    queue?: DexMailQueue;
    queueName?: string;
    jobName?: string;
}
export type MailerConfig = ({
    transport: "smtp";
} & SmtpMailConfig & MailerSharedConfig) | ({
    transport: "http";
} & HttpMailConfig & MailerSharedConfig) | ({
    provider: DexMailProvider;
} & MailerSharedConfig);
/**
 * Creates a DexMailer backed by SMTP, a generic HTTP mail API, or a custom provider,
 * with optional queue delegation via mailer.send(msg, { queue: true }).
 */
export declare function createMailer(cfg: MailerConfig): DexMailer;
