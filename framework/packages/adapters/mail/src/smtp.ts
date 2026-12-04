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
}

interface SmtpReply {
  code: number;
  lines: string[];
  raw: string;
}

interface SmtpSocketState {
  buffer: string;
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

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeSubject(subject: string): string {
  const clean = sanitizeHeaderValue(subject);
  if (/^[\x20-\x7E]*$/.test(clean)) {
    return clean;
  }
  const encoded = Buffer.from(clean, "utf8").toString("base64");
  return `=?UTF-8?B?${encoded}?=`;
}

export function extractEmailAddress(input: string): string {
  const clean = sanitizeHeaderValue(input);
  const match = clean.match(/<([^<>]+)>/);
  return (match ? match[1] : clean).trim();
}

export function normalizeRecipients(to: string | string[]): string[] {
  const list = Array.isArray(to) ? to : [to];
  return list.map((addr) => addr.trim()).filter((addr) => addr.length > 0);
}

/**
 * Normalizes line endings to CRLF and applies RFC 5321 dot-stuffing
 * so lines beginning with '.' are escaped as '..'.
 */
export function dotStuffSmtpBody(raw: string): string {
  const crlf = raw.replace(/\r?\n/g, "\r\n");
  return crlf
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

export interface BuiltSmtpMessage {
  messageId: string;
  raw: string;
}

/**
 * Builds an RFC 5322 / MIME email message ready for SMTP DATA transmission.
 */
export function buildSmtpMessage(
  msg: DexMailMessage & { from: string },
): BuiltSmtpMessage {
  const recipients = normalizeRecipients(msg.to);
  if (recipients.length === 0) {
    throw new Error("Mail message must specify at least one recipient");
  }

  const domain = extractEmailAddress(msg.from).split("@")[1] || "localhost";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;

  const lines: string[] = [
    `From: ${sanitizeHeaderValue(msg.from)}`,
    `To: ${recipients.map(sanitizeHeaderValue).join(", ")}`,
    `Subject: ${encodeSubject(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
  ];

  if (msg.replyTo) {
    lines.push(`Reply-To: ${sanitizeHeaderValue(msg.replyTo)}`);
  }

  if (msg.headers) {
    for (const [k, v] of Object.entries(msg.headers)) {
      const cleanKey = sanitizeHeaderValue(k).replace(/:/g, "");
      if (cleanKey) {
        lines.push(`${cleanKey}: ${sanitizeHeaderValue(v)}`);
      }
    }
  }

  const hasText = msg.text !== undefined;
  const hasHtml = msg.html !== undefined;

  if (hasText && hasHtml) {
    const boundary = `dex_${crypto.randomUUID().replace(/-/g, "")}`;
    lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    lines.push("");
    lines.push(`--${boundary}`);
    lines.push("Content-Type: text/plain; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push((msg.text ?? "").replace(/\r?\n/g, "\r\n"));
    lines.push(`--${boundary}`);
    lines.push("Content-Type: text/html; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push((msg.html ?? "").replace(/\r?\n/g, "\r\n"));
    lines.push(`--${boundary}--`);
  } else if (hasHtml) {
    lines.push("Content-Type: text/html; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push((msg.html ?? "").replace(/\r?\n/g, "\r\n"));
  } else {
    lines.push("Content-Type: text/plain; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push((msg.text ?? "").replace(/\r?\n/g, "\r\n"));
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

    // Final line of an SMTP reply has a space (or end-of-line) at index 3, not '-'
    const match = line.match(/^(\d{3})([ -])(.*)$/);
    if (match && match[2] === " ") {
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

function createSocketHandler(): SocketHandler<SmtpSocketState> {
  return {
    data(socket, chunk) {
      const state = socket.data;
      state.buffer += Buffer.from(chunk).toString("utf8");
      parseCompletedReplies(state);
    },
    drain(socket) {
      const state = socket.data;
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
      if (!state.handshakeWaiter) return;
      const hw = state.handshakeWaiter;
      state.handshakeWaiter = null;
      if (!success && authError) {
        hw.reject(authError);
      } else {
        hw.resolve();
      }
    },
    error(socket, err) {
      failWaiters(socket.data, err);
    },
    close(socket, err) {
      failWaiters(
        socket.data,
        err ?? new Error("SMTP connection closed unexpectedly"),
      );
    },
  };
}

function readReply(state: SmtpSocketState): Promise<SmtpReply> {
  if (state.replyQueue.length > 0) {
    return Promise.resolve(state.replyQueue.shift()!);
  }
  if (state.closedError) {
    return Promise.reject(state.closedError);
  }
  return new Promise<SmtpReply>((resolve, reject) => {
    state.pendingWaiters.push({ resolve, reject });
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
): Promise<SmtpReply> {
  writeRaw(socket, `${command}\r\n`);
  const reply = await readReply(socket.data);
  if (!expectedCodes.includes(reply.code)) {
    throw new Error(
      `SMTP command "${command.split(" ")[0]}" failed with ${reply.code}: ${reply.raw}`,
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

      const user = cfg.user ?? Bun.env.SMTP_USER;
      const pass = cfg.pass ?? Bun.env.SMTP_PASS;
      const from = msg.from ?? cfg.from ?? Bun.env.MAIL_FROM;
      if (!from) {
        throw new Error(
          "Missing sender address: set msg.from, cfg.from, or MAIL_FROM",
        );
      }

      const implicitTls = cfg.tls ?? port === 465;
      const ehloHost = cfg.ehloHost ?? "localhost";
      const recipients = normalizeRecipients(msg.to);
      if (recipients.length === 0) {
        throw new Error("Mail message must specify at least one recipient");
      }

      const state: SmtpSocketState = {
        buffer: "",
        pendingWaiters: [],
        replyQueue: [],
        writeQueue: [],
        closedError: null,
        handshakeWaiter: null,
      };
      const handler = createSocketHandler();

      let socket = await Bun.connect<SmtpSocketState>({
        hostname: host,
        port,
        data: state,
        socket: handler,
        ...(implicitTls ? { tls: cfg.tlsOptions ?? true } : {}),
      });

      try {
        const greeting = await readReply(state);
        if (greeting.code !== 220) {
          throw new Error(`Unexpected SMTP greeting ${greeting.code}: ${greeting.raw}`);
        }

        let ehlo = await sendCommand(socket, `EHLO ${ehloHost}`, [250]);
        let caps = parseCapabilities(ehlo);

        const shouldStartTls =
          !implicitTls &&
          (cfg.starttls === true || (cfg.starttls !== false && caps.starttls));

        if (shouldStartTls) {
          await sendCommand(socket, "STARTTLS", [220]);
          const handshakePromise = new Promise<void>((resolve, reject) => {
            state.handshakeWaiter = { resolve, reject };
          });
          const [, tlsSocket] = socket.upgradeTLS({
            data: state,
            tls: cfg.tlsOptions ?? true,
            socket: handler,
          });
          socket = tlsSocket;
          await handshakePromise;
          ehlo = await sendCommand(socket, `EHLO ${ehloHost}`, [250]);
          caps = parseCapabilities(ehlo);
        }

        if (user && pass) {
          const preferLogin =
            cfg.authMethod === "login" ||
            (!cfg.authMethod && !caps.authPlain && caps.authLogin);

          if (preferLogin) {
            await sendCommand(socket, "AUTH LOGIN", [334]);
            await sendCommand(
              socket,
              Buffer.from(user, "utf8").toString("base64"),
              [334],
            );
            await sendCommand(
              socket,
              Buffer.from(pass, "utf8").toString("base64"),
              [235],
            );
          } else {
            const token = Buffer.from(`\0${user}\0${pass}`, "utf8").toString(
              "base64",
            );
            await sendCommand(socket, `AUTH PLAIN ${token}`, [235]);
          }
        }

        await sendCommand(
          socket,
          `MAIL FROM:<${extractEmailAddress(from)}>`,
          [250],
        );

        for (const rcpt of recipients) {
          await sendCommand(
            socket,
            `RCPT TO:<${extractEmailAddress(rcpt)}>`,
            [250, 251],
          );
        }

        await sendCommand(socket, "DATA", [354]);
        const built = buildSmtpMessage({ ...msg, from });
        const stuffed = dotStuffSmtpBody(built.raw);
        writeRaw(socket, `${stuffed}\r\n.\r\n`);
        const dataReply = await readReply(state);
        if (dataReply.code !== 250) {
          throw new Error(
            `SMTP DATA failed with ${dataReply.code}: ${dataReply.raw}`,
          );
        }

        // Best-effort QUIT; ignore teardown errors after message acceptance.
        try {
          writeRaw(socket, "QUIT\r\n");
          await readReply(state);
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
