import type { Socket, SocketHandler, TLSOptions } from "bun";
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

interface SmtpReply {
  code: number;
  lines: string[];
  raw: string;
}

interface SmtpSocketState {
  activeSocket: Socket<SmtpSocketState> | null;
  buffer: string;
  decoder: TextDecoder;
  pendingWaiters: Array<{
    resolve: (reply: SmtpReply) => void;
    reject: (err: Error) => void;
  }>;
  replyQueue: SmtpReply[];
  writeQueue: Uint8Array[];
  closedError: Error | null;
  handshakeWaiter: {
    resolve: () => void;
    reject: (err: Error) => void;
  } | null;
}

const DEFAULT_SMTP_TIMEOUT_MS = 15_000;
const MAX_RFC2047_BYTES_PER_CHUNK = 42;
const QP_MAX_LINE_LEN = 75;
const BASE64_LINE_LEN = 76;

const RESERVED_HEADERS = new Set([
  "from",
  "to",
  "cc",
  "bcc",
  "subject",
  "content-type",
  "mime-version",
  "date",
  "message-id",
]);

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function normalizeCrlf(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");
}

function encodeRfc2047Folded(text: string): string {
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const cp of text) {
    const cpBytes = Buffer.byteLength(cp, "utf8");
    if (current && currentBytes + cpBytes > MAX_RFC2047_BYTES_PER_CHUNK) {
      chunks.push(
        `=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`,
      );
      current = cp;
      currentBytes = cpBytes;
    } else {
      current += cp;
      currentBytes += cpBytes;
    }
  }
  if (current) {
    chunks.push(
      `=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`,
    );
  }
  return chunks.join("\r\n ");
}

function encodeSubject(subject: string): string {
  const clean = sanitizeHeaderValue(subject);
  if (/^[\x20-\x7E]*$/.test(clean)) {
    if (clean.length <= 68) {
      return clean;
    }
    const words = clean.split(" ");
    if (words.every((w) => w.length <= 900)) {
      const lines: string[] = [];
      let line = "";
      for (const word of words) {
        const limit = lines.length === 0 ? 68 : 76;
        if (line && line.length + 1 + word.length > limit) {
          lines.push(line);
          line = word;
        } else {
          line = line ? `${line} ${word}` : word;
        }
      }
      if (line) lines.push(line);
      return lines.join("\r\n ");
    }
    return encodeRfc2047Folded(clean);
  }
  return encodeRfc2047Folded(clean);
}

function encodeQuotedPrintable(raw: string): string {
  const lines = normalizeCrlf(raw).split("\r\n");
  const outLines: string[] = [];

  for (const line of lines) {
    const cps = Array.from(line);
    let current = "";

    for (let i = 0; i < cps.length; i++) {
      const cp = cps[i]!;
      const isLast = i === cps.length - 1;
      const code = cp.codePointAt(0)!;
      let token: string;

      if (code === 0x09 || code === 0x20) {
        token = isLast
          ? `=${code.toString(16).toUpperCase().padStart(2, "0")}`
          : cp;
      } else if (code >= 0x21 && code <= 0x7e && code !== 0x3d) {
        token = cp;
      } else {
        const bytes = Buffer.from(cp, "utf8");
        token = "";
        for (const b of bytes) {
          token += `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
        }
      }

      if (current.length + token.length > QP_MAX_LINE_LEN) {
        outLines.push(`${current}=`);
        current = token;
      } else {
        current += token;
      }
    }

    outLines.push(current);
  }

  return outLines.join("\r\n");
}

function encodeBase64Lines(bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += BASE64_LINE_LEN) {
    lines.push(b64.slice(i, i + BASE64_LINE_LEN));
  }
  return lines.join("\r\n");
}

export function extractEmailAddress(input: string): string {
  if (/[\r\n\x00-\x1F\x7F]/.test(input)) {
    throw new Error("Invalid email address: control characters are not allowed");
  }
  const trimmed = input.trim();
  let addr: string;
  if (trimmed.includes("<") || trimmed.includes(">")) {
    const match = trimmed.match(/^[^<>]*<([^<>]+)>$/);
    if (!match) {
      throw new Error("Invalid email address: malformed angle brackets");
    }
    addr = match[1]!.trim();
  } else {
    addr = trimmed;
  }
  if (!addr || /[<>\s\r\n\x00-\x1F\x7F]/.test(addr)) {
    throw new Error("Invalid email address");
  }
  const atIdx = addr.indexOf("@");
  if (
    atIdx <= 0 ||
    atIdx !== addr.lastIndexOf("@") ||
    atIdx === addr.length - 1
  ) {
    throw new Error("Invalid email address: must include a valid local@domain");
  }
  return addr;
}

export function normalizeRecipients(to: string | string[]): string[] {
  const list = Array.isArray(to) ? to : [to];
  return list.map((addr) => addr.trim()).filter((addr) => addr.length > 0);
}

/**
 * Normalizes line endings (including standalone CR) to CRLF and applies RFC 5321
 * dot-stuffing so lines beginning with '.' are escaped as '..'.
 */
export function dotStuffSmtpBody(raw: string): string {
  const crlf = normalizeCrlf(raw);
  return crlf
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

export interface BuiltSmtpMessage {
  messageId: string;
  raw: string;
}

function pushBodyMimeParts(
  lines: string[],
  msg: Pick<DexMailMessage, "text" | "html">,
): void {
  const hasText = msg.text !== undefined;
  const hasHtml = msg.html !== undefined;

  if (hasText && hasHtml) {
    const boundary = `dex_alt_${crypto.randomUUID().replace(/-/g, "")}`;
    lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    lines.push("");
    lines.push(`--${boundary}`);
    lines.push("Content-Type: text/plain; charset=utf-8");
    lines.push("Content-Transfer-Encoding: quoted-printable");
    lines.push("");
    lines.push(encodeQuotedPrintable(msg.text ?? ""));
    lines.push(`--${boundary}`);
    lines.push("Content-Type: text/html; charset=utf-8");
    lines.push("Content-Transfer-Encoding: quoted-printable");
    lines.push("");
    lines.push(encodeQuotedPrintable(msg.html ?? ""));
    lines.push(`--${boundary}--`);
  } else if (hasHtml) {
    lines.push("Content-Type: text/html; charset=utf-8");
    lines.push("Content-Transfer-Encoding: quoted-printable");
    lines.push("");
    lines.push(encodeQuotedPrintable(msg.html ?? ""));
  } else {
    lines.push("Content-Type: text/plain; charset=utf-8");
    lines.push("Content-Transfer-Encoding: quoted-printable");
    lines.push("");
    lines.push(encodeQuotedPrintable(msg.text ?? ""));
  }
}

/**
 * Builds an RFC 5322 / MIME email message ready for SMTP DATA transmission.
 */
export function buildSmtpMessage(
  msg: DexMailMessage & { from: string },
): BuiltSmtpMessage {
  const toRecipients = normalizeRecipients(msg.to);
  const ccRecipients = msg.cc ? normalizeRecipients(msg.cc) : [];
  const bccRecipients = msg.bcc ? normalizeRecipients(msg.bcc) : [];
  if (
    toRecipients.length === 0 &&
    ccRecipients.length === 0 &&
    bccRecipients.length === 0
  ) {
    throw new Error("Mail message must specify at least one recipient");
  }

  const domain = extractEmailAddress(msg.from).split("@")[1] || "localhost";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;

  const lines: string[] = [`From: ${sanitizeHeaderValue(msg.from)}`];
  if (toRecipients.length > 0) {
    lines.push(`To: ${toRecipients.map(sanitizeHeaderValue).join(", ")}`);
  }
  if (ccRecipients.length > 0) {
    lines.push(`Cc: ${ccRecipients.map(sanitizeHeaderValue).join(", ")}`);
  }
  lines.push(
    `Subject: ${encodeSubject(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
  );

  if (msg.replyTo) {
    lines.push(`Reply-To: ${sanitizeHeaderValue(msg.replyTo)}`);
  }

  if (msg.headers) {
    for (const [k, v] of Object.entries(msg.headers)) {
      const cleanKey = sanitizeHeaderValue(k).replace(/:/g, "").trim();
      if (!cleanKey) continue;
      if (/[\s\x00-\x1F\x7F]/.test(cleanKey)) {
        throw new Error(`Invalid header name "${cleanKey}"`);
      }
      if (RESERVED_HEADERS.has(cleanKey.toLowerCase())) {
        throw new Error(
          `Cannot override reserved header "${cleanKey}" in msg.headers`,
        );
      }
      lines.push(`${cleanKey}: ${sanitizeHeaderValue(v)}`);
    }
  }

  const attachments = msg.attachments ?? [];
  if (attachments.length > 0) {
    const mixedBoundary = `dex_mix_${crypto.randomUUID().replace(/-/g, "")}`;
    lines.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
    lines.push("");
    lines.push(`--${mixedBoundary}`);
    pushBodyMimeParts(lines, msg);

    for (const att of attachments) {
      const safeFilename = sanitizeHeaderValue(att.filename).replace(
        /["\\]/g,
        "_",
      );
      const safeContentType = sanitizeHeaderValue(
        att.contentType ?? "application/octet-stream",
      );
      const bytes =
        att.content instanceof Uint8Array
          ? att.content
          : Buffer.from(
              att.content,
              att.encoding === "base64" ? "base64" : "utf8",
            );

      lines.push(`--${mixedBoundary}`);
      lines.push(`Content-Type: ${safeContentType}; name="${safeFilename}"`);
      lines.push(
        `Content-Disposition: ${att.cid ? "inline" : "attachment"}; filename="${safeFilename}"`,
      );
      if (att.cid) {
        const cleanCid = sanitizeHeaderValue(att.cid).replace(/[<>]/g, "");
        lines.push(`Content-ID: <${cleanCid}>`);
      }
      lines.push("Content-Transfer-Encoding: base64");
      lines.push("");
      lines.push(encodeBase64Lines(bytes));
    }

    lines.push(`--${mixedBoundary}--`);
  } else {
    pushBodyMimeParts(lines, msg);
  }

  return {
    messageId,
    raw: lines.join("\r\n"),
  };
}

function parseCompletedReplies(state: SmtpSocketState): void {
  let collected: string[] = [];

  while (true) {
    const idx = state.buffer.indexOf("\r\n");
    if (idx === -1) break;

    const line = state.buffer.slice(0, idx);
    state.buffer = state.buffer.slice(idx + 2);
    collected.push(line);

    // Final line of an SMTP reply has a space or end-of-line after the 3-digit code, not '-'
    const match = line.match(/^(\d{3})(?:([ -])(.*))?$/);
    if (match && match[2] !== "-") {
      const code = Number(match[1]);
      const reply: SmtpReply = {
        code,
        lines: collected,
        raw: collected.join("\r\n"),
      };
      collected = [];
      const waiter = state.pendingWaiters.shift();
      if (waiter) {
        waiter.resolve(reply);
      } else {
        state.replyQueue.push(reply);
      }
    }
  }

  if (collected.length > 0) {
    // Re-prepend incomplete multiline reply so we wait for the final line.
    state.buffer = collected.join("\r\n") + "\r\n" + state.buffer;
  }
}

function failWaiters(state: SmtpSocketState, err: Error): void {
  state.closedError = err;
  while (state.pendingWaiters.length > 0) {
    state.pendingWaiters.shift()!.reject(err);
  }
  if (state.handshakeWaiter) {
    const hw = state.handshakeWaiter;
    state.handshakeWaiter = null;
    hw.reject(err);
  }
}

function createSocketHandler(
  allowInsecureTls: boolean,
): SocketHandler<SmtpSocketState> {
  return {
    data(socket, chunk) {
      const state = socket.data;
      if (state.activeSocket && socket !== state.activeSocket) return;
      state.buffer += state.decoder.decode(chunk, { stream: true });
      parseCompletedReplies(state);
    },
    drain(socket) {
      const state = socket.data;
      if (state.activeSocket && socket !== state.activeSocket) return;
      while (state.writeQueue.length > 0) {
        const next = state.writeQueue[0]!;
        const written = socket.write(next);
        if (written < next.length) {
          state.writeQueue[0] = next.subarray(written);
          return;
        }
        state.writeQueue.shift();
      }
    },
    handshake(_socket, success, authError) {
      const state = _socket.data;
      if (state.activeSocket && _socket !== state.activeSocket) return;
      if (!state.handshakeWaiter) return;
      const hw = state.handshakeWaiter;
      state.handshakeWaiter = null;
      if (!success) {
        if (allowInsecureTls) {
          hw.resolve();
        } else {
          hw.reject(authError ?? new Error("TLS handshake failed"));
        }
      } else {
        hw.resolve();
      }
    },
    error(socket, err) {
      const state = socket.data;
      if (state.activeSocket && socket !== state.activeSocket) return;
      failWaiters(state, err);
    },
    close(socket, err) {
      const state = socket.data;
      if (state.activeSocket && socket !== state.activeSocket) return;
      failWaiters(
        state,
        err ?? new Error("SMTP connection closed unexpectedly"),
      );
    },
  };
}

function readReply(
  state: SmtpSocketState,
  timeoutMs: number,
): Promise<SmtpReply> {
  if (state.replyQueue.length > 0) {
    return Promise.resolve(state.replyQueue.shift()!);
  }
  if (state.closedError) {
    return Promise.reject(state.closedError);
  }
  return new Promise<SmtpReply>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waiter = {
      resolve: (reply: SmtpReply) => {
        if (timer !== undefined) clearTimeout(timer);
        resolve(reply);
      },
      reject: (err: Error) => {
        if (timer !== undefined) clearTimeout(timer);
        reject(err);
      },
    };
    timer = setTimeout(() => {
      const idx = state.pendingWaiters.indexOf(waiter);
      if (idx !== -1) {
        state.pendingWaiters.splice(idx, 1);
      }
      reject(new Error(`SMTP reply timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    state.pendingWaiters.push(waiter);
  });
}

function writeRaw(socket: Socket<SmtpSocketState>, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  const state = socket.data;
  if (state.writeQueue.length > 0) {
    state.writeQueue.push(bytes);
    return;
  }
  const written = socket.write(bytes);
  if (written < bytes.length) {
    state.writeQueue.push(bytes.subarray(written));
  }
}

async function sendCommand(
  socket: Socket<SmtpSocketState>,
  command: string,
  expectedCodes: number[],
  timeoutMs: number,
  logLabel?: string,
): Promise<SmtpReply> {
  writeRaw(socket, `${command}\r\n`);
  const reply = await readReply(socket.data, timeoutMs);
  if (!expectedCodes.includes(reply.code)) {
    const label = logLabel ?? command.split(" ")[0];
    throw new Error(
      `SMTP command "${label}" failed with ${reply.code}: ${reply.raw}`,
    );
  }
  return reply;
}

function parseCapabilities(ehloReply: SmtpReply): {
  starttls: boolean;
  authPlain: boolean;
  authLogin: boolean;
} {
  let starttls = false;
  let authPlain = false;
  let authLogin = false;

  for (const line of ehloReply.lines) {
    const upper = line.slice(4).trim().toUpperCase();
    if (upper === "STARTTLS") {
      starttls = true;
    } else if (upper.startsWith("AUTH ") || upper.startsWith("AUTH=")) {
      const tokens = upper.slice(5).split(/\s+/);
      if (tokens.includes("PLAIN")) authPlain = true;
      if (tokens.includes("LOGIN")) authLogin = true;
    }
  }

  return { starttls, authPlain, authLogin };
}

/**
 * Creates a zero-dependency SMTP mail transport powered by Bun.connect.
 * Environment variables (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM)
 * are resolved lazily on each send().
 */
export function createSmtpTransport(
  cfg: SmtpMailConfig = {},
): DexMailProvider {
  return {
    async send(msg: DexMailMessage): Promise<{ id?: string }> {
      const host = cfg.host ?? Bun.env.SMTP_HOST;
      if (!host) {
        throw new Error(
          "Missing SMTP host: set SMTP_HOST or pass { host } to createSmtpTransport()",
        );
      }

      const rawPort = cfg.port ?? Bun.env.SMTP_PORT;
      const port = rawPort !== undefined ? Number(rawPort) : 587;
      if (!Number.isFinite(port) || port <= 0) {
        throw new Error(`Invalid SMTP port: ${String(rawPort)}`);
      }

      const timeoutMs = cfg.timeoutMs ?? DEFAULT_SMTP_TIMEOUT_MS;
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error(`Invalid SMTP timeoutMs: ${String(cfg.timeoutMs)}`);
      }

      const user = cfg.user ?? Bun.env.SMTP_USER;
      const pass = cfg.pass ?? Bun.env.SMTP_PASS;
      if ((user && !pass) || (!user && pass)) {
        throw new Error(
          "Invalid SMTP authentication config: both user and pass must be provided",
        );
      }

      const from = msg.from ?? cfg.from ?? Bun.env.MAIL_FROM;
      if (!from) {
        throw new Error(
          "Missing sender address: set msg.from, cfg.from, or MAIL_FROM",
        );
      }

      const implicitTls = cfg.tls ?? port === 465;
      const ehloHost =
        (cfg.ehloHost ?? "localhost")
          .replace(/[\r\n].*$/s, "")
          .replace(/\s+/g, "") || "localhost";
      const toRecipients = normalizeRecipients(msg.to);
      const ccRecipients = msg.cc ? normalizeRecipients(msg.cc) : [];
      const bccRecipients = msg.bcc ? normalizeRecipients(msg.bcc) : [];
      const allRecipients = [...toRecipients, ...ccRecipients, ...bccRecipients];
      if (allRecipients.length === 0) {
        throw new Error("Mail message must specify at least one recipient");
      }

      const fromAddress = extractEmailAddress(from);
      const rcptAddresses = allRecipients.map(extractEmailAddress);
      const allowInsecureTls = Boolean(
        cfg.tlsOptions &&
          typeof cfg.tlsOptions === "object" &&
          cfg.tlsOptions.rejectUnauthorized === false,
      );

      const state: SmtpSocketState = {
        activeSocket: null,
        buffer: "",
        decoder: new TextDecoder("utf-8"),
        pendingWaiters: [],
        replyQueue: [],
        writeQueue: [],
        closedError: null,
        handshakeWaiter: null,
      };
      const handler = createSocketHandler(allowInsecureTls);

      let connectTimedOut = false;
      let connectTimer: ReturnType<typeof setTimeout> | undefined;
      let socket: Socket<SmtpSocketState>;
      try {
        socket = await new Promise<Socket<SmtpSocketState>>((resolve, reject) => {
          connectTimer = setTimeout(() => {
            connectTimedOut = true;
            reject(new Error(`SMTP connect timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          Bun.connect<SmtpSocketState>({
            hostname: host,
            port,
            data: state,
            socket: handler,
            ...(implicitTls ? { tls: cfg.tlsOptions ?? true } : {}),
          }).then(
            (s) => {
              if (connectTimedOut) {
                try {
                  s.end();
                } catch {
                  // Ignore late close
                }
                return;
              }
              resolve(s);
            },
            (err) => {
              if (!connectTimedOut) reject(err);
            },
          );
        });
      } finally {
        if (connectTimer !== undefined) clearTimeout(connectTimer);
      }
      state.activeSocket = socket;

      try {
        const greeting = await readReply(state, timeoutMs);
        if (greeting.code !== 220) {
          throw new Error(`Unexpected SMTP greeting ${greeting.code}: ${greeting.raw}`);
        }

        let ehlo = await sendCommand(socket, `EHLO ${ehloHost}`, [250], timeoutMs);
        let caps = parseCapabilities(ehlo);

        const hasCredentials = Boolean(user && pass);
        const requireStartTls =
          !implicitTls &&
          cfg.starttls !== false &&
          (cfg.starttls === true || hasCredentials);
        if (requireStartTls && !caps.starttls) {
          throw new Error(
            "SMTP server does not advertise STARTTLS, which is required when authentication or starttls: true is configured (set starttls: false to allow plaintext)",
          );
        }

        const shouldStartTls =
          !implicitTls && cfg.starttls !== false && caps.starttls;

        if (shouldStartTls) {
          await sendCommand(socket, "STARTTLS", [220], timeoutMs);
          let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
          const handshakePromise = new Promise<void>((resolve, reject) => {
            handshakeTimer = setTimeout(() => {
              state.handshakeWaiter = null;
              reject(
                new Error(`SMTP TLS handshake timed out after ${timeoutMs}ms`),
              );
            }, timeoutMs);
            state.handshakeWaiter = {
              resolve: () => {
                if (handshakeTimer !== undefined) clearTimeout(handshakeTimer);
                resolve();
              },
              reject: (err: Error) => {
                if (handshakeTimer !== undefined) clearTimeout(handshakeTimer);
                reject(err);
              },
            };
          });
          try {
            // Discard any pre-TLS buffered bytes/replies before switching to TLS.
            state.buffer = "";
            state.replyQueue.length = 0;
            state.decoder = new TextDecoder("utf-8");
            const [, tlsSocket] = socket.upgradeTLS({
              data: state,
              tls: cfg.tlsOptions ?? true,
              socket: handler,
            });
            state.buffer = "";
            state.replyQueue.length = 0;
            state.activeSocket = tlsSocket;
            socket = tlsSocket;
            await handshakePromise;
          } finally {
            if (handshakeTimer !== undefined) clearTimeout(handshakeTimer);
          }
          ehlo = await sendCommand(socket, `EHLO ${ehloHost}`, [250], timeoutMs);
          caps = parseCapabilities(ehlo);
        }

        if (user && pass) {
          if (cfg.authMethod === "login" && !caps.authLogin) {
            throw new Error("SMTP server does not advertise AUTH LOGIN support");
          }
          if (cfg.authMethod === "plain" && !caps.authPlain) {
            throw new Error("SMTP server does not advertise AUTH PLAIN support");
          }
          if (!cfg.authMethod && !caps.authPlain && !caps.authLogin) {
            throw new Error(
              "SMTP server does not advertise a supported AUTH mechanism (PLAIN or LOGIN)",
            );
          }

          const preferLogin =
            cfg.authMethod === "login" ||
            (!cfg.authMethod && !caps.authPlain && caps.authLogin);

          if (preferLogin) {
            await sendCommand(socket, "AUTH LOGIN", [334], timeoutMs, "AUTH LOGIN");
            await sendCommand(
              socket,
              Buffer.from(user, "utf8").toString("base64"),
              [334],
              timeoutMs,
              "AUTH LOGIN <username>",
            );
            await sendCommand(
              socket,
              Buffer.from(pass, "utf8").toString("base64"),
              [235],
              timeoutMs,
              "AUTH LOGIN <password>",
            );
          } else {
            const token = Buffer.from(`\0${user}\0${pass}`, "utf8").toString(
              "base64",
            );
            await sendCommand(
              socket,
              `AUTH PLAIN ${token}`,
              [235],
              timeoutMs,
              "AUTH PLAIN",
            );
          }
        }

        await sendCommand(socket, `MAIL FROM:<${fromAddress}>`, [250], timeoutMs);

        for (const rcptAddress of rcptAddresses) {
          await sendCommand(
            socket,
            `RCPT TO:<${rcptAddress}>`,
            [250, 251],
            timeoutMs,
          );
        }

        await sendCommand(socket, "DATA", [354], timeoutMs);
        const built = buildSmtpMessage({ ...msg, from });
        const stuffed = dotStuffSmtpBody(built.raw);
        writeRaw(socket, `${stuffed}\r\n.\r\n`);
        const dataReply = await readReply(state, timeoutMs);
        if (dataReply.code !== 250) {
          throw new Error(
            `SMTP DATA failed with ${dataReply.code}: ${dataReply.raw}`,
          );
        }

        // Best-effort QUIT; ignore teardown errors after message acceptance.
        try {
          writeRaw(socket, "QUIT\r\n");
          await readReply(state, timeoutMs);
        } catch {
          // Ignore close after DATA acceptance
        }

        return { id: built.messageId };
      } finally {
        try {
          socket.end();
        } catch {
          // Ignore already-closed socket
        }
      }
    },
  };
}
