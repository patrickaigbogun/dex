import type { DexMailMessage, DexMailProvider } from "./types.ts";
export type MailFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export interface HttpMailConfig {
    url?: string;
    apiKey?: string;
    from?: string;
    authHeader?: string;
    authPrefix?: string;
    headers?: Record<string, string>;
    formatPayload?: (msg: DexMailMessage & {
        from?: string;
    }) => unknown;
    fetch?: MailFetch;
    /** Request timeout in milliseconds (default 15_000). */
    timeoutMs?: number;
}
/**
 * Creates a provider-agnostic HTTP mail transport compatible with Resend,
 * Postmark, SendGrid, Mailgun, or custom webhook/API endpoints.
 * Environment variables (MAIL_API_URL, MAIL_API_KEY, MAIL_FROM) are resolved lazily.
 */
export declare function createHttpMailTransport(cfg?: HttpMailConfig): DexMailProvider;
