import type { DexMailMessage, DexMailProvider } from "./types.ts";

export type MailFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface HttpMailConfig {
  url?: string;
  apiKey?: string;
  from?: string;
  authHeader?: string;
  authPrefix?: string;
  headers?: Record<string, string>;
  formatPayload?: (msg: DexMailMessage & { from?: string }) => unknown;
  fetch?: MailFetch;
  /** Request timeout in milliseconds (default 15_000). */
  timeoutMs?: number;
}

const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const MAX_ERROR_BODY_LENGTH = 512;

function sanitizeErrorBody(raw: string, maxLen = MAX_ERROR_BODY_LENGTH): string {
  const clean = raw.replace(/[\x00-\x1F\x7F]+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}...`;
}

function defaultFormatPayload(
  msg: DexMailMessage & { from?: string },
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    to: msg.to,
    subject: msg.subject,
  };
  if (msg.from !== undefined) payload.from = msg.from;
  if (msg.cc !== undefined) payload.cc = msg.cc;
  if (msg.bcc !== undefined) payload.bcc = msg.bcc;
  if (msg.html !== undefined) payload.html = msg.html;
  if (msg.text !== undefined) payload.text = msg.text;
  if (msg.replyTo !== undefined) payload.reply_to = msg.replyTo;
  if (msg.headers !== undefined) payload.headers = msg.headers;
  if (msg.attachments !== undefined) {
    payload.attachments = msg.attachments.map((att) =>
      att.content instanceof Uint8Array
        ? {
            ...att,
            content: Buffer.from(att.content).toString("base64"),
            encoding: "base64" as const,
          }
        : att,
    );
  }
  return payload;
}

/**
 * Creates a provider-agnostic HTTP mail transport compatible with Resend,
 * Postmark, SendGrid, Mailgun, or custom webhook/API endpoints.
 * Environment variables (MAIL_API_URL, MAIL_API_KEY, MAIL_FROM) are resolved lazily.
 */
export function createHttpMailTransport(
  cfg: HttpMailConfig = {},
): DexMailProvider {
  return {
    async send(msg: DexMailMessage): Promise<{ id?: string }> {
      const url = cfg.url ?? Bun.env.MAIL_API_URL;
      if (!url) {
        throw new Error(
          "Missing mail API URL: set MAIL_API_URL or pass { url } to createHttpMailTransport()",
        );
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        throw new Error(`Invalid mail API URL: ${url}`);
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error(
          `Unsupported mail API URL scheme "${parsedUrl.protocol}": only http: and https: are allowed`,
        );
      }

      const timeoutMs = cfg.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error(`Invalid HTTP mail timeoutMs: ${String(cfg.timeoutMs)}`);
      }

      const apiKey = cfg.apiKey ?? Bun.env.MAIL_API_KEY;
      const from = msg.from ?? cfg.from ?? Bun.env.MAIL_FROM;
      const authHeader = cfg.authHeader ?? "Authorization";
      const authPrefix =
        cfg.authPrefix ?? (authHeader.toLowerCase() === "authorization" ? "Bearer " : "");

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(cfg.headers ?? {}),
      };
      if (apiKey) {
        headers[authHeader] = `${authPrefix}${apiKey}`;
      }

      const body = (cfg.formatPayload ?? defaultFormatPayload)({
        ...msg,
        ...(from !== undefined ? { from } : {}),
      });

      const fetchImpl = cfg.fetch ?? globalThis.fetch;
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const text = await res.text();
      if (!res.ok) {
        throw new Error(
          `Mail HTTP API failed (${res.status} ${res.statusText}): ${sanitizeErrorBody(text)}`,
        );
      }

      if (!text) {
        return {};
      }

      try {
        const data = JSON.parse(text) as Record<string, unknown>;
        const id =
          typeof data.id === "string"
            ? data.id
            : typeof data.messageId === "string"
              ? data.messageId
              : typeof data.MessageID === "string"
                ? data.MessageID
                : undefined;
        return id !== undefined ? { id } : {};
      } catch {
        return {};
      }
    },
  };
}
