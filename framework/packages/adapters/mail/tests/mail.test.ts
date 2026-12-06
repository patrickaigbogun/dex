import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Socket, SocketHandler } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildSmtpMessage,
  createMailer,
  dotStuffSmtpBody,
  extractEmailAddress,
  type DexMailMessage,
  type DexMailProvider,
} from "../src/index.ts";

describe("@dex/adapter-mail", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = ["MAIL_API_URL", "MAIL_API_KEY", "MAIL_FROM", "SMTP_HOST", "SMTP_PORT"];

  beforeEach(() => {
    for (const k of envKeys) {
      savedEnv[k] = Bun.env[k];
      delete Bun.env[k];
    }
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) {
        delete Bun.env[k];
      } else {
        Bun.env[k] = savedEnv[k];
      }
    }
  });

  describe("Generic HTTP driver", () => {
    test("sends email over real Bun.serve HTTP server with lazy env resolution, Uint8Array base64 attachments, and returns id", async () => {
      const requests: Array<{
        path: string;
        method: string;
        headers: Headers;
        body: unknown;
      }> = [];

      const srv = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/v1/send") {
            const body = await req.json();
            requests.push({
              path: url.pathname,
              method: req.method,
              headers: req.headers,
              body,
            });
            return Response.json({ id: "msg_123" }, { status: 200 });
          }
          if (url.pathname === "/postmark") {
            const body = await req.json();
            requests.push({
              path: url.pathname,
              method: req.method,
              headers: req.headers,
              body,
            });
            return Response.json({ MessageID: "pm_456" }, { status: 200 });
          }
          return new Response("Not Found", { status: 404 });
        },
      });

      try {
        const mailer = createMailer({
          transport: "http",
        });

        // Set env vars lazily after createMailer()
        Bun.env.MAIL_API_URL = `${srv.url.origin}/v1/send`;
        Bun.env.MAIL_API_KEY = "secret-api-key";
        Bun.env.MAIL_FROM = "noreply@dex.test";

        const rawAttachment = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f]);
        const result = await mailer.send({
          to: "user@example.com",
          subject: "Welcome",
          html: "<p>Hello!</p>",
          replyTo: "support@dex.test",
          attachments: [
            {
              filename: "hello.bin",
              content: rawAttachment,
              contentType: "application/octet-stream",
            },
          ],
        });

        expect(result).toEqual({ id: "msg_123" });
        expect(requests).toHaveLength(1);
        expect(requests[0]!.method).toBe("POST");
        expect(requests[0]!.path).toBe("/v1/send");
        expect(requests[0]!.headers.get("authorization")).toBe("Bearer secret-api-key");
        expect(requests[0]!.headers.get("content-type")).toBe("application/json");
        expect(requests[0]!.body).toEqual({
          from: "noreply@dex.test",
          to: "user@example.com",
          subject: "Welcome",
          html: "<p>Hello!</p>",
          reply_to: "support@dex.test",
          attachments: [
            {
              filename: "hello.bin",
              content: Buffer.from(rawAttachment).toString("base64"),
              encoding: "base64",
              contentType: "application/octet-stream",
            },
          ],
        });

        // Custom authHeader and formatPayload against real loopback server
        const postmarkMailer = createMailer({
          transport: "http",
          url: `${srv.url.origin}/postmark`,
          apiKey: "pm-token-xyz",
          authHeader: "X-Postmark-Server-Token",
          formatPayload: (msg) => ({
            From: msg.from,
            To: Array.isArray(msg.to) ? msg.to.join(",") : msg.to,
            Subject: msg.subject,
            TextBody: msg.text,
          }),
        });

        const pmRes = await postmarkMailer.send({
          from: "app@dex.test",
          to: ["a@dex.test", "b@dex.test"],
          subject: "Update",
          text: "Plain text body",
        });

        expect(pmRes).toEqual({ id: "pm_456" });
        expect(requests).toHaveLength(2);
        expect(requests[1]!.headers.get("x-postmark-server-token")).toBe("pm-token-xyz");
        expect(requests[1]!.body).toEqual({
          From: "app@dex.test",
          To: "a@dex.test,b@dex.test",
          Subject: "Update",
          TextBody: "Plain text body",
        });
      } finally {
        srv.stop(true);
      }
    });

    test("enforces AbortSignal.timeout on stalling route, truncates/sanitizes HTTP error bodies, and rejects non-HTTP schemes", async () => {
      const longControlError = `\x00\x07${"E".repeat(600)}\n\tEND`;

      const srv = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/stall") {
            await Bun.sleep(400);
            return Response.json({ id: "late" });
          }
          if (url.pathname === "/fail-long") {
            return new Response(longControlError, {
              status: 502,
              statusText: "Bad Gateway",
            });
          }
          return new Response("Unauthorized", {
            status: 401,
            statusText: "Unauthorized",
          });
        },
      });

      try {
        // Missing URL
        const missingUrlMailer = createMailer({ transport: "http" });
        await expect(
          missingUrlMailer.send({ to: "a@b.com", subject: "Hi", text: "Body" }),
        ).rejects.toThrow(/MAIL_API_URL/i);

        // ftp:// scheme rejection
        const ftpMailer = createMailer({
          transport: "http",
          url: "ftp://mail.example.test/send",
        });
        await expect(
          ftpMailer.send({ to: "a@b.com", subject: "Hi", text: "Body" }),
        ).rejects.toThrow(/Unsupported mail API URL scheme "ftp:"/i);

        // HTTP 401 error propagation
        const unauthorizedMailer = createMailer({
          transport: "http",
          url: `${srv.url.origin}/fail-401`,
        });
        await expect(
          unauthorizedMailer.send({ to: "a@b.com", subject: "Hi", text: "Body" }),
        ).rejects.toThrow(/\(401 Unauthorized\): Unauthorized/);

        // sanitizeErrorBody strips control chars and truncates at 512 chars with '...'
        const longFailMailer = createMailer({
          transport: "http",
          url: `${srv.url.origin}/fail-long`,
        });
        let caughtLong: unknown;
        try {
          await longFailMailer.send({ to: "a@b.com", subject: "Hi", text: "Body" });
        } catch (err) {
          caughtLong = err;
        }
        expect(caughtLong).toBeInstanceOf(Error);
        const msg = (caughtLong as Error).message;
        expect(msg).toMatch(/^Mail HTTP API failed \(502 Bad Gateway\): /);
        expect(msg).not.toMatch(/[\x00-\x1F\x7F]/);
        expect(msg.endsWith(`${"E".repeat(512)}...`)).toBe(true);
        expect(msg).not.toContain("END");

        // Stalling route aborts via AbortSignal.timeout(timeoutMs)
        const stallingMailer = createMailer({
          transport: "http",
          url: `${srv.url.origin}/stall`,
          timeoutMs: 40,
        });
        let timeoutErr: unknown;
        try {
          await stallingMailer.send({ to: "a@b.com", subject: "Hi", text: "Body" });
        } catch (err) {
          timeoutErr = err;
        }
        expect(timeoutErr).toBeDefined();
        expect(String((timeoutErr as Error)?.name ?? timeoutErr)).toMatch(
          /TimeoutError|AbortError|Error/i,
        );
      } finally {
        srv.stop(true);
      }
    });
  });

  describe("Queue delegation", () => {
    test("delegates send(msg, { queue: true }) to configured queue", async () => {
      const enqueued: Array<{
        queueName: string;
        jobName: string;
        payload: unknown;
      }> = [];
      let directSendCount = 0;

      const mailer = createMailer({
        from: "app@dex.test",
        provider: {
          async send() {
            directSendCount++;
            return { id: "direct" };
          },
        },
        queue: {
          async enqueue(queueName, jobName, payload) {
            enqueued.push({ queueName, jobName, payload });
            return { id: "job_99" };
          },
        },
      });

      const res = await mailer.send(
        { to: "user@dex.test", subject: "Async", text: "Queued email" },
        { queue: true },
      );

      expect(directSendCount).toBe(0);
      expect(res).toEqual({ id: "job_99", queued: true });
      expect(enqueued).toEqual([
        {
          queueName: "mail",
          jobName: "send",
          payload: {
            from: "app@dex.test",
            to: "user@dex.test",
            subject: "Async",
            text: "Queued email",
          },
        },
      ]);
    });

    test("throws if { queue: true } is passed without a queue", async () => {
      const mailer = createMailer({
        provider: { async send() { return {}; } },
      });
      await expect(
        mailer.send({ to: "a@b.com", subject: "Hi" }, { queue: true }),
      ).rejects.toThrow(/no queue adapter configured/i);
    });
  });

  describe("SMTP message builder, framing, and socket protocol", () => {
    test("builds multipart MIME messages, prevents header injection, and dot-stuffs DATA", () => {
      const built = buildSmtpMessage({
        from: "Dex <noreply@dex.test>",
        to: ["alice@dex.test", "bob@dex.test"],
        subject: "Hello\r\nBcc: evil@attacker.test",
        replyTo: "support@dex.test",
        headers: { "X-Dex-Trace": "trace-1" },
        text: "Line 1\n.Leading dot",
        html: "<p>Hello</p>",
      });

      expect(built.messageId).toMatch(/^<.+@dex\.test>$/);
      expect(built.raw).toContain("From: Dex <noreply@dex.test>");
      expect(built.raw).toContain("To: alice@dex.test, bob@dex.test");
      expect(built.raw).toContain("Subject: Hello Bcc: evil@attacker.test");
      expect(built.raw).not.toContain("\r\nBcc:");
      expect(built.raw).toContain("X-Dex-Trace: trace-1");
      expect(built.raw).toContain("multipart/alternative");

      const stuffed = dotStuffSmtpBody("First line\n.Dot line\r\n..Two dots\nEnd");
      expect(stuffed).toBe("First line\r\n..Dot line\r\n...Two dots\r\nEnd");
    });

    test("performs full SMTP session (EHLO, AUTH PLAIN, MAIL FROM, RCPT TO, DATA, QUIT) over Bun.connect", async () => {
      const transcript: string[] = [];
      let receivedData = "";
      let inDataMode = false;
      let dataBuf = "";

      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(socket) {
            socket.write("220 localhost ESMTP Mock\r\n");
          },
          data(socket, chunk) {
            const text = Buffer.from(chunk).toString("utf8");
            if (inDataMode) {
              dataBuf += text;
              const endMarker = dataBuf.indexOf("\r\n.\r\n");
              if (endMarker !== -1) {
                receivedData = dataBuf.slice(0, endMarker);
                const rest = dataBuf.slice(endMarker + 5);
                inDataMode = false;
                dataBuf = "";
                socket.write("250 2.0.0 Ok: queued as mock-1\r\n");
                if (rest.startsWith("QUIT")) {
                  transcript.push("QUIT");
                  socket.write("221 2.0.0 Bye\r\n");
                  socket.end();
                }
              }
              return;
            }

            for (const line of text.split("\r\n").filter(Boolean)) {
              transcript.push(line);
              if (line.startsWith("EHLO ")) {
                socket.write("250-localhost\r\n250 AUTH PLAIN LOGIN\r\n");
              } else if (line.startsWith("AUTH PLAIN ")) {
                socket.write("235 2.7.0 Authentication successful\r\n");
              } else if (line.startsWith("MAIL FROM:")) {
                socket.write("250 2.1.0 Ok\r\n");
              } else if (line.startsWith("RCPT TO:")) {
                socket.write("250 2.1.5 Ok\r\n");
              } else if (line === "DATA") {
                inDataMode = true;
                socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
              } else if (line === "QUIT") {
                socket.write("221 2.0.0 Bye\r\n");
                socket.end();
              }
            }
          },
        },
      });

      try {
        const mailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          user: "smtp-user",
          pass: "smtp-pass",
          from: "Dex <noreply@dex.test>",
          starttls: false,
        });

        const res = await mailer.send({
          to: "Alice <alice@dex.test>",
          subject: "SMTP Test",
          text: "Hello\n.Dot",
        });

        expect(res.id).toMatch(/^<.+@dex\.test>$/);
        expect(transcript[0]).toBe("EHLO localhost");
        expect(transcript[1]).toBe(
          `AUTH PLAIN ${Buffer.from("\0smtp-user\0smtp-pass").toString("base64")}`,
        );
        expect(transcript[2]).toBe("MAIL FROM:<noreply@dex.test>");
        expect(transcript[3]).toBe("RCPT TO:<alice@dex.test>");
        expect(transcript[4]).toBe("DATA");
        expect(receivedData).toContain("Subject: SMTP Test");
        expect(receivedData).toContain("\r\n..Dot");
      } finally {
        server.stop(true);
      }
    });

    test("parses bare 250\\r\\n and 221\\r\\n replies without trailing space", async () => {
      let inDataMode = false;
      let dataBuf = "";

      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(socket) {
            socket.write("220\r\n");
          },
          data(socket, chunk) {
            const text = Buffer.from(chunk).toString("utf8");
            if (inDataMode) {
              dataBuf += text;
              const endMarker = dataBuf.indexOf("\r\n.\r\n");
              if (endMarker !== -1) {
                const rest = dataBuf.slice(endMarker + 5);
                inDataMode = false;
                dataBuf = "";
                socket.write("250\r\n");
                if (rest.startsWith("QUIT")) {
                  socket.write("221\r\n");
                  socket.end();
                }
              }
              return;
            }

            for (const line of text.split("\r\n").filter(Boolean)) {
              if (line.startsWith("EHLO ") || line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
                socket.write("250\r\n");
              } else if (line === "DATA") {
                inDataMode = true;
                socket.write("354\r\n");
              } else if (line === "QUIT") {
                socket.write("221\r\n");
                socket.end();
              }
            }
          },
        },
      });

      try {
        const mailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          from: "noreply@dex.test",
          starttls: false,
        });

        const res = await mailer.send({
          to: "alice@dex.test",
          subject: "Bare reply test",
          text: "Works with bare codes",
        });

        expect(res.id).toMatch(/^<.+@dex\.test>$/);
      } finally {
        server.stop(true);
      }
    });

    test("normalizes standalone CR before dot-stuffing to prevent SMTP smuggling", () => {
      const stuffed = dotStuffSmtpBody("hello\r.\rworld\r.hidden");
      expect(stuffed).toBe("hello\r\n..\r\nworld\r\n..hidden");

      const built = buildSmtpMessage({
        from: "noreply@dex.test",
        to: "alice@dex.test",
        subject: "Smuggling test",
        text: "body\r.\rQUIT",
      });
      expect(dotStuffSmtpBody(built.raw)).toContain("body\r\n..\r\nQUIT");
    });

    test("rejects angle-bracket and control-character email injection", async () => {
      expect(() =>
        extractEmailAddress("evil@a.com>\r\nRCPT TO:<victim@b.com>"),
      ).toThrow();
      expect(() =>
        extractEmailAddress("evil@a.com> <victim@b.com>"),
      ).toThrow();
      expect(() => extractEmailAddress("Alice <a b@dex.test>")).toThrow();
      expect(() => extractEmailAddress("a@dex.test>")).toThrow();
      expect(() => extractEmailAddress("<a@dex.test")).toThrow();
      expect(extractEmailAddress("Alice <alice@dex.test>")).toBe(
        "alice@dex.test",
      );

      const mailer = createMailer({
        transport: "smtp",
        host: "127.0.0.1",
        port: 2525,
        from: "noreply@dex.test",
      });
      await expect(
        mailer.send({
          to: "victim@dex.test> <evil@attacker.test>",
          subject: "Injection",
          text: "Blocked",
        }),
      ).rejects.toThrow(/Invalid email address/i);
    });

    test("enforces timeoutMs when SMTP server stalls", async () => {
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open() {
            // Intentionally send no greeting to simulate stalled server
          },
          data() {},
        },
      });

      try {
        const mailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          from: "noreply@dex.test",
          timeoutMs: 50,
        });

        await expect(
          mailer.send({
            to: "alice@dex.test",
            subject: "Timeout",
            text: "Should time out",
          }),
        ).rejects.toThrow(/timed out/i);
      } finally {
        server.stop(true);
      }
    });

    test("performs STARTTLS upgrade, re-EHLO, and AUTH LOGIN with self-signed cert when rejectUnauthorized is false, and rejects untrusted cert when true", async () => {
      const certDir = await mkdtemp(path.join(os.tmpdir(), "dex-smtp-tls-"));
      const keyPath = path.join(certDir, "server.key");
      const certPath = path.join(certDir, "server.crt");

      const gen = Bun.spawnSync([
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ]);
      if (gen.exitCode !== 0) {
        throw new Error(`openssl failed: ${gen.stderr.toString()}`);
      }

      const keyPem = await Bun.file(keyPath).text();
      const certPem = await Bun.file(certPath).text();

      interface ConnState {
        activeSocket: Socket<ConnState>;
        upgraded: boolean;
        authStep: "none" | "user" | "pass";
        authUser?: string;
        inDataMode: boolean;
        lineBuf: string;
        dataBuf: string;
      }

      const transcript: string[] = [];
      let receivedData = "";

      const handlePlainOrTlsData = (socket: Socket<ConnState>, chunk: Buffer | Uint8Array) => {
        const state = socket.data;
        if (socket !== state.activeSocket) return;
        const text = Buffer.from(chunk).toString("utf8");

        if (state.inDataMode) {
          state.dataBuf += text;
          const endMarker = state.dataBuf.indexOf("\r\n.\r\n");
          if (endMarker !== -1) {
            receivedData = state.dataBuf.slice(0, endMarker);
            const rest = state.dataBuf.slice(endMarker + 5);
            state.inDataMode = false;
            state.dataBuf = "";
            socket.write("250 2.0.0 Ok: queued over TLS\r\n");
            if (rest) {
              state.lineBuf += rest;
            }
          } else {
            return;
          }
        } else {
          state.lineBuf += text;
        }

        while (!state.inDataMode) {
          const idx = state.lineBuf.indexOf("\r\n");
          if (idx === -1) break;
          const line = state.lineBuf.slice(0, idx);
          state.lineBuf = state.lineBuf.slice(idx + 2);
          if (!line) continue;

          if (state.authStep === "user") {
            state.authUser = Buffer.from(line, "base64").toString("utf8");
            transcript.push(`AUTH_LOGIN_USER:${state.authUser}`);
            state.authStep = "pass";
            socket.write("334 UGFzc3dvcmQ6\r\n");
            continue;
          }
          if (state.authStep === "pass") {
            const pass = Buffer.from(line, "base64").toString("utf8");
            transcript.push(`AUTH_LOGIN_PASS:${pass}`);
            state.authStep = "none";
            if (state.authUser === "tls-user" && pass === "tls-secret") {
              socket.write("235 2.7.0 Authentication successful\r\n");
            } else {
              socket.write("535 5.7.8 Auth failed\r\n");
            }
            continue;
          }

          transcript.push(`${state.upgraded ? "TLS:" : "PLAIN:"}${line}`);

          if (line.startsWith("EHLO ")) {
            if (!state.upgraded) {
              socket.write("250-localhost\r\n250 STARTTLS\r\n");
            } else {
              socket.write("250-localhost\r\n250 AUTH LOGIN\r\n");
            }
          } else if (line === "STARTTLS") {
            socket.write("220 2.0.0 Ready to start TLS\r\n");
            state.upgraded = true;
            const [, tlsSocket] = socket.upgradeTLS({
              data: state,
              tls: {
                key: keyPem,
                cert: certPem,
              },
              socket: tlsSocketHandler,
            });
            state.activeSocket = tlsSocket;
            return;
          } else if (line === "AUTH LOGIN") {
            state.authStep = "user";
            socket.write("334 VXNlcm5hbWU6\r\n");
          } else if (line.startsWith("MAIL FROM:")) {
            socket.write("250 2.1.0 Ok\r\n");
          } else if (line.startsWith("RCPT TO:")) {
            socket.write("250 2.1.5 Ok\r\n");
          } else if (line === "DATA") {
            state.inDataMode = true;
            socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
            if (state.lineBuf.length > 0) {
              const remaining = state.lineBuf;
              state.lineBuf = "";
              handlePlainOrTlsData(socket, Buffer.from(remaining, "utf8"));
              return;
            }
          } else if (line === "QUIT") {
            socket.write("221 2.0.0 Bye\r\n");
            socket.end();
          }
        }
      };

      const tlsSocketHandler: SocketHandler<ConnState> = {
        data: handlePlainOrTlsData,
        error() {},
        close() {},
      };

      const server = Bun.listen<ConnState>({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(socket) {
            socket.data = {
              activeSocket: socket,
              upgraded: false,
              authStep: "none",
              inDataMode: false,
              lineBuf: "",
              dataBuf: "",
            };
            socket.write("220 localhost ESMTP StartTLS Mock\r\n");
          },
          data: handlePlainOrTlsData,
          error() {},
          close() {},
        },
      });

      try {
        const trustedRejectingMailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          user: "tls-user",
          pass: "tls-secret",
          from: "Dex <noreply@dex.test>",
          starttls: true,
          tlsOptions: { rejectUnauthorized: true },
        });

        await expect(
          trustedRejectingMailer.send({
            to: "alice@dex.test",
            subject: "Should fail TLS verify",
            text: "Untrusted self-signed cert",
          }),
        ).rejects.toThrow();

        transcript.length = 0;

        const insecureMailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          user: "tls-user",
          pass: "tls-secret",
          from: "Dex <noreply@dex.test>",
          starttls: true,
          tlsOptions: { rejectUnauthorized: false },
        });

        const res = await insecureMailer.send({
          to: "alice@dex.test",
          subject: "STARTTLS Test",
          text: "Encrypted payload",
        });

        expect(res.id).toMatch(/^<.+@dex\.test>$/);
        expect(transcript).toEqual([
          "PLAIN:EHLO localhost",
          "PLAIN:STARTTLS",
          "TLS:EHLO localhost",
          "TLS:AUTH LOGIN",
          "AUTH_LOGIN_USER:tls-user",
          "AUTH_LOGIN_PASS:tls-secret",
          "TLS:MAIL FROM:<noreply@dex.test>",
          "TLS:RCPT TO:<alice@dex.test>",
          "TLS:DATA",
          "TLS:QUIT",
        ]);
        expect(receivedData).toContain("Subject: STARTTLS Test");
        expect(receivedData).toContain("Encrypted payload");
      } finally {
        server.stop(true);
        await rm(certDir, { recursive: true, force: true });
      }
    });

    test("propagates 535 Auth failed and 550 Mailbox unavailable SMTP errors", async () => {
      const server = Bun.listen<{ mode: "auth" | "rcpt" }>({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(socket) {
            socket.data = { mode: "auth" };
            socket.write("220 localhost ESMTP Error Mock\r\n");
          },
          data(socket, chunk) {
            const text = Buffer.from(chunk).toString("utf8");
            for (const line of text.split("\r\n").filter(Boolean)) {
              if (line.startsWith("EHLO ")) {
                socket.write("250-localhost\r\n250 AUTH PLAIN LOGIN\r\n");
              } else if (line.startsWith("AUTH PLAIN ")) {
                socket.write("535 5.7.8 Auth failed\r\n");
              } else if (line.startsWith("MAIL FROM:")) {
                socket.write("250 2.1.0 Ok\r\n");
              } else if (line.startsWith("RCPT TO:")) {
                socket.write("550 5.1.1 Mailbox unavailable\r\n");
              } else if (line === "QUIT") {
                socket.write("221 2.0.0 Bye\r\n");
                socket.end();
              }
            }
          },
        },
      });

      try {
        const authFailMailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          user: "bad-user",
          pass: "wrong-pass",
          from: "noreply@dex.test",
          starttls: false,
        });

        await expect(
          authFailMailer.send({
            to: "alice@dex.test",
            subject: "Auth Fail",
            text: "Hi",
          }),
        ).rejects.toThrow(/535.*Auth failed/);

        const rcptFailMailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          from: "noreply@dex.test",
          starttls: false,
        });

        await expect(
          rcptFailMailer.send({
            to: "missing@dex.test",
            subject: "Mailbox Fail",
            text: "Hi",
          }),
        ).rejects.toThrow(/550.*Mailbox unavailable/);
      } finally {
        server.stop(true);
      }
    });

    test("requires STARTTLS by default when credentials are configured", async () => {
      const commands: string[] = [];
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(socket) {
            socket.write("220 localhost ESMTP Plaintext Mock\r\n");
          },
          data(socket, chunk) {
            const text = Buffer.from(chunk).toString("utf8");
            for (const line of text.split("\r\n").filter(Boolean)) {
              commands.push(line);
              if (line.startsWith("EHLO ")) {
                socket.write("250-localhost\r\n250 AUTH PLAIN LOGIN\r\n");
              }
            }
          },
        },
      });

      try {
        const mailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          user: "smtp-user",
          pass: "smtp-secret",
          from: "noreply@dex.test",
        });

        await expect(
          mailer.send({
            to: "alice@dex.test",
            subject: "Requires STARTTLS",
            text: "Must not send credentials in plaintext",
          }),
        ).rejects.toThrow(/does not advertise STARTTLS/i);

        expect(commands.some((c) => c.startsWith("AUTH"))).toBe(false);
      } finally {
        server.stop(true);
      }
    });

    test("redacts Base64 credentials in AUTH LOGIN error messages", async () => {
      let step: "cmd" | "user" | "pass" = "cmd";
      let rejectOnUser = false;

      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(socket) {
            socket.write("220 localhost ESMTP AuthLogin Mock\r\n");
          },
          data(socket, chunk) {
            const text = Buffer.from(chunk).toString("utf8");
            for (const line of text.split("\r\n").filter(Boolean)) {
              if (step === "user") {
                step = rejectOnUser ? "cmd" : "pass";
                if (rejectOnUser) {
                  socket.write("535 5.7.8 Unknown username\r\n");
                } else {
                  socket.write("334 UGFzc3dvcmQ6\r\n");
                }
                continue;
              }
              if (step === "pass") {
                step = "cmd";
                socket.write("535 5.7.8 Bad password\r\n");
                continue;
              }
              if (line.startsWith("EHLO ")) {
                socket.write("250-localhost\r\n250 AUTH LOGIN\r\n");
              } else if (line === "AUTH LOGIN") {
                step = "user";
                socket.write("334 VXNlcm5hbWU6\r\n");
              }
            }
          },
        },
      });

      const user = "secret-login-user";
      const pass = "super-secret-login-pass";
      const userB64 = Buffer.from(user, "utf8").toString("base64");
      const passB64 = Buffer.from(pass, "utf8").toString("base64");

      try {
        const mailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          user,
          pass,
          from: "noreply@dex.test",
          authMethod: "login",
          starttls: false,
        });

        let passErr: Error | undefined;
        try {
          await mailer.send({
            to: "alice@dex.test",
            subject: "Auth Login Pass Error",
            text: "Hi",
          });
        } catch (err) {
          passErr = err as Error;
        }
        expect(passErr).toBeDefined();
        expect(passErr!.message).toContain("AUTH LOGIN <password>");
        expect(passErr!.message).toContain("535");
        expect(passErr!.message).not.toContain(passB64);
        expect(passErr!.message).not.toContain(pass);
        expect(passErr!.message).not.toContain(userB64);

        rejectOnUser = true;
        step = "cmd";
        let userErr: Error | undefined;
        try {
          await mailer.send({
            to: "alice@dex.test",
            subject: "Auth Login User Error",
            text: "Hi",
          });
        } catch (err) {
          userErr = err as Error;
        }
        expect(userErr).toBeDefined();
        expect(userErr!.message).toContain("AUTH LOGIN <username>");
        expect(userErr!.message).toContain("535");
        expect(userErr!.message).not.toContain(userB64);
        expect(userErr!.message).not.toContain(user);
      } finally {
        server.stop(true);
      }
    });

    test("rejects reserved header overrides in buildSmtpMessage", () => {
      const reserved = [
        "From",
        "To",
        "Cc",
        "Bcc",
        "Subject",
        "Content-Type",
        "MIME-Version",
        "Date",
        "Message-ID",
      ];

      for (const header of reserved) {
        expect(() =>
          buildSmtpMessage({
            from: "noreply@dex.test",
            to: "alice@dex.test",
            subject: "Header guard",
            text: "Hi",
            headers: { [header]: "spoofed" },
          }),
        ).toThrow(/Cannot override reserved header/i);
      }
    });

    test("builds Cc/Bcc headers and multipart/mixed attachments MIME message and delivers all envelope recipients", async () => {
      const built = buildSmtpMessage({
        from: "Dex <noreply@dex.test>",
        to: "alice@dex.test",
        cc: ["carol@dex.test", "dave@dex.test"],
        bcc: "hidden@dex.test",
        subject: "Report with attachments",
        text: "See attached.",
        html: "<p>See attached.</p>",
        attachments: [
          {
            filename: 'report "Q1"\\final.txt',
            content: new TextEncoder().encode("quarterly-data"),
            contentType: "text/plain",
          },
          {
            filename: "logo.png",
            content: Buffer.from("pngdata").toString("base64"),
            encoding: "base64",
            contentType: "image/png",
            cid: "<logo@dex.test>",
          },
        ],
      });

      expect(built.raw).toContain("To: alice@dex.test\r\n");
      expect(built.raw).toContain("Cc: carol@dex.test, dave@dex.test\r\n");
      expect(built.raw).not.toContain("\r\nBcc:");
      expect(built.raw).not.toContain("hidden@dex.test");
      expect(built.raw).toContain('Content-Type: multipart/mixed; boundary="dex_mix_');
      expect(built.raw).toContain('Content-Type: multipart/alternative; boundary="dex_alt_');
      expect(built.raw).toContain(
        'Content-Disposition: attachment; filename="report _Q1__final.txt"',
      );
      expect(built.raw).toContain(
        Buffer.from("quarterly-data", "utf8").toString("base64"),
      );
      expect(built.raw).toContain(
        'Content-Disposition: inline; filename="logo.png"',
      );
      expect(built.raw).toContain("Content-ID: <logo@dex.test>");
      expect(built.raw).toContain(
        Buffer.from("pngdata", "utf8").toString("base64"),
      );

      // Verify SMTP envelope sends RCPT TO for to, cc, and bcc while DATA omits Bcc
      const rcptTos: string[] = [];
      let receivedData = "";
      let inDataMode = false;
      let dataBuf = "";

      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(socket) {
            socket.write("220 localhost ESMTP Mock\r\n");
          },
          data(socket, chunk) {
            const text = Buffer.from(chunk).toString("utf8");
            if (inDataMode) {
              dataBuf += text;
              const endMarker = dataBuf.indexOf("\r\n.\r\n");
              if (endMarker !== -1) {
                receivedData = dataBuf.slice(0, endMarker);
                const rest = dataBuf.slice(endMarker + 5);
                inDataMode = false;
                dataBuf = "";
                socket.write("250 2.0.0 Ok\r\n");
                if (rest.startsWith("QUIT")) {
                  socket.write("221 Bye\r\n");
                  socket.end();
                }
              }
              return;
            }
            for (const line of text.split("\r\n").filter(Boolean)) {
              if (line.startsWith("EHLO ") || line.startsWith("MAIL FROM:")) {
                socket.write("250 Ok\r\n");
              } else if (line.startsWith("RCPT TO:")) {
                rcptTos.push(line);
                socket.write("250 Ok\r\n");
              } else if (line === "DATA") {
                inDataMode = true;
                socket.write("354 End data\r\n");
              } else if (line === "QUIT") {
                socket.write("221 Bye\r\n");
                socket.end();
              }
            }
          },
        },
      });

      try {
        const mailer = createMailer({
          transport: "smtp",
          host: "127.0.0.1",
          port: server.port,
          from: "noreply@dex.test",
          starttls: false,
        });

        await mailer.send({
          to: "alice@dex.test",
          cc: "carol@dex.test",
          bcc: "hidden@dex.test",
          subject: "Envelope Cc/Bcc",
          text: "Body",
          attachments: [{ filename: "note.txt", content: "hello" }],
        });

        expect(rcptTos).toEqual([
          "RCPT TO:<alice@dex.test>",
          "RCPT TO:<carol@dex.test>",
          "RCPT TO:<hidden@dex.test>",
        ]);
        expect(receivedData).toContain("Cc: carol@dex.test");
        expect(receivedData).not.toContain("hidden@dex.test");
        expect(receivedData).toContain('filename="note.txt"');
      } finally {
        server.stop(true);
      }
    });
  });

  describe("Custom provider override", () => {
    test("delegates directly to custom DexMailProvider", async () => {
      const sent: DexMailMessage[] = [];
      const customProvider: DexMailProvider = {
        async send(msg) {
          sent.push(msg);
          return { id: "custom-1" };
        },
      };

      const mailer = createMailer({ provider: customProvider });
      const res = await mailer.send({
        from: "a@dex.test",
        to: "b@dex.test",
        subject: "Custom",
        text: "Hi",
      });

      expect(res).toEqual({ id: "custom-1" });
      expect(sent).toHaveLength(1);
    });
  });
});
