import type { TLSOptions } from "bun";
import type { DexMailMessage, DexMailProvider } from "./types.ts";
export interface SmtpMailConfig {
    host?: string;
    port?: number;
    user?: string;
    pass?: string;
    from?: string;
    /** Use implicit TLS on connect (defaults to true when port === 465). */
    tls?: boolean;
    /** Enable STARTTLS upgrade when server advertises it (defaults to true when !tls). */
    starttls?: boolean;
    tlsOptions?: TLSOptions;
    ehloHost?: string;
    authMethod?: "plain" | "login";
    /** Timeout in milliseconds for connect, reply reads, and TLS handshakes (default 15_000). */
    timeoutMs?: number;
}
export declare function extractEmailAddress(input: string): string;
export declare function normalizeRecipients(to: string | string[]): string[];
/**
 * Normalizes line endings (including standalone CR) to CRLF and applies RFC 5321
 * dot-stuffing so lines beginning with '.' are escaped as '..'.
 */
export declare function dotStuffSmtpBody(raw: string): string;
export interface BuiltSmtpMessage {
    messageId: string;
    raw: string;
}
/**
 * Builds an RFC 5322 / MIME email message ready for SMTP DATA transmission.
 */
export declare function buildSmtpMessage(msg: DexMailMessage & {
    from: string;
}): BuiltSmtpMessage;
/**
 * Creates a zero-dependency SMTP mail transport powered by Bun.connect.
 * Environment variables (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM)
 * are resolved lazily on each send().
 */
export declare function createSmtpTransport(cfg?: SmtpMailConfig): DexMailProvider;
