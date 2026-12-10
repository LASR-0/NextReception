import nodemailer from "nodemailer";
import type { MailConfig } from "./config.js";
import type { NotificationChannel } from "./generated/prisma/enums.js";

// How notifications leave the API (brief 4, architecture decision 9). Each
// channel takes a finished message and delivers it, or throws; the outbox
// worker (outbox.ts) decides what to send, retries and records the result.
// Email is the only channel; Teams can be added beside it.

// One finished message to one person. Everything in it is already escaped
// for its part (emails.ts builds it).
export interface OutgoingMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Channel {
  send(message: OutgoingMessage): Promise<void>;
}

export type Channels = Record<NotificationChannel, Channel>;

// What a channel hands its transport: nodemailer's message options, as far
// as the email channel uses them.
export interface TransportMessage {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  disableFileAccess: true;
  disableUrlAccess: true;
}

export interface EmailTransport {
  sendMail(message: TransportMessage): Promise<unknown>;
  close(): void;
}

export interface EmailChannelOptions {
  transport: EmailTransport;
  from: { name: string; address: string };
  // Every message goes here instead, when set (D93): the developer's own
  // address. The subject names who it was for.
  redirectTo: string | null;
}

export function createEmailChannel({
  transport,
  from,
  redirectTo,
}: EmailChannelOptions): Channel {
  return {
    async send(message) {
      await transport.sendMail({
        from,
        to: redirectTo ?? message.to,
        subject:
          redirectTo === null
            ? message.subject
            : `[For ${message.to}] ${message.subject}`,
        text: message.text,
        html: message.html,
        // An automated message (RFC 3834), so out-of-office replies aren't
        // sent back to a mailbox nobody reads (D97).
        headers: { "Auto-Submitted": "auto-generated" },
        // Nothing in a message may make nodemailer read a file or fetch a
        // URL.
        disableFileAccess: true,
        disableUrlAccess: true,
      });
    },
  };
}

// Give up on a relay that doesn't answer well before the worker's next try,
// rather than nodemailer's minutes.
const CONNECTION_TIMEOUT_MS = 10_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 30_000;

// The relay's connection settings: STARTTLS on the relay's port, refusing
// to go on unencrypted, as AssetCheckout does. The certificate isn't
// checked (D104): the connection is encrypted, but the relay's identity
// isn't verified.
export function smtpOptions(mail: MailConfig) {
  return {
    host: mail.host,
    port: mail.port,
    secure: false,
    requireTLS: true,
    tls: { rejectUnauthorized: false },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    ...(mail.auth === null ? {} : { auth: mail.auth }),
  } as const;
}

// The real relay. Refused under the test runner, so no test can open a
// connection to it: tests use the memory transport.
export function createSmtpTransport(
  mail: MailConfig,
  env: NodeJS.ProcessEnv = process.env,
): EmailTransport {
  if (env.NODE_ENV === "test" || env.VITEST !== undefined) {
    throw new Error("Tests can't use the SMTP transport");
  }
  return nodemailer.createTransport(smtpOptions(mail));
}

// One message the memory transport took, as nodemailer composed it.
export interface CapturedEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  // The whole MIME message, as the relay would have received it.
  raw: string;
}

// For tests: composes each message with nodemailer exactly as for the
// relay, keeps it, and sends nothing anywhere. `failNext` makes the next
// sends throw, as a relay that's down would.
export class MemoryTransport implements EmailTransport {
  readonly sent: CapturedEmail[] = [];
  private failures: Error[] = [];
  private readonly composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "unix",
  });

  failNext(count = 1, error = new Error("Connection refused")): void {
    for (let i = 0; i < count; i += 1) this.failures.push(error);
  }

  async sendMail(message: TransportMessage): Promise<unknown> {
    const failure = this.failures.shift();
    if (failure !== undefined) throw failure;
    const info = await this.composer.sendMail(message);
    // A Buffer, as `buffer: true` asks.
    if (!Buffer.isBuffer(info.message)) throw new Error("Expected a buffer");
    this.sent.push({
      from: `${message.from.name} <${message.from.address}>`,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: message.headers,
      raw: info.message.toString(),
    });
    return info;
  }

  close(): void {
    this.composer.close();
  }
}
