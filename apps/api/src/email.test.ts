import { describe, expect, test } from "vitest";
import type { MailConfig } from "./config.js";
import {
  MemoryTransport,
  createEmailChannel,
  createSmtpTransport,
  smtpOptions,
} from "./email.js";

// The email channel and its transports (brief 4, B1). Every address here
// is invented, and nothing is sent anywhere.

const MAIL: MailConfig = {
  host: "smtp.example.org",
  port: 587,
  auth: { user: "service-account", pass: "not a real password" },
  from: { name: "Example Reception", address: "reception@example.org" },
  redirectTo: null,
};

const MESSAGE = {
  to: "sam.example@example.org",
  subject: "Alex Sample has arrived at Example North",
  text: "Alex Sample has arrived at Example North.",
  html: "<p>Alex Sample has arrived at Example North.</p>",
};

describe("the email channel", () => {
  test("sends from the configured sender, to the person, as an automated message", async () => {
    const transport = new MemoryTransport();
    const channel = createEmailChannel({
      transport,
      from: MAIL.from,
      redirectTo: null,
    });
    await channel.send(MESSAGE);
    expect(transport.sent).toEqual([
      expect.objectContaining({
        from: "Example Reception <reception@example.org>",
        to: "sam.example@example.org",
        subject: "Alex Sample has arrived at Example North",
        text: MESSAGE.text,
        html: MESSAGE.html,
      }),
    ]);
    const raw = transport.sent[0]?.raw ?? "";
    expect(raw).toMatch(/^Auto-Submitted: auto-generated$/m);
    expect(raw).toMatch(/^To: sam\.example@example\.org$/m);
    // No reply-to: replies aren't read (D97).
    expect(raw).not.toMatch(/^Reply-To:/im);
    // Plain text and HTML together.
    expect(raw).toContain("multipart/alternative");
  });

  test("in development, sends everything to the redirect, naming who it was for (D93)", async () => {
    const transport = new MemoryTransport();
    const channel = createEmailChannel({
      transport,
      from: MAIL.from,
      redirectTo: "developer@example.org",
    });
    await channel.send(MESSAGE);
    expect(transport.sent).toEqual([
      expect.objectContaining({
        to: "developer@example.org",
        subject:
          "[For sam.example@example.org] Alex Sample has arrived at Example North",
      }),
    ]);
    expect(transport.sent[0]?.raw).not.toMatch(
      /^To: .*sam\.example@example\.org/m,
    );
  });

  test("passes on a transport's failure, sending nothing", async () => {
    const transport = new MemoryTransport();
    transport.failNext();
    const channel = createEmailChannel({
      transport,
      from: MAIL.from,
      redirectTo: null,
    });
    await expect(channel.send(MESSAGE)).rejects.toThrow("Connection refused");
    expect(transport.sent).toEqual([]);
    await channel.send(MESSAGE);
    expect(transport.sent).toHaveLength(1);
  });

  test("keeps a line break in a subject from becoming a header", async () => {
    const transport = new MemoryTransport();
    const channel = createEmailChannel({
      transport,
      from: MAIL.from,
      redirectTo: null,
    });
    await channel.send({
      ...MESSAGE,
      subject: "Alex\r\nBcc: everyone@example.org has arrived",
    });
    expect(transport.sent[0]?.raw).not.toMatch(/^Bcc:/im);
  });
});

describe("the relay", () => {
  test("is reached with STARTTLS required, the login, short timeouts and no certificate check (D104)", () => {
    expect(smtpOptions(MAIL)).toEqual({
      host: "smtp.example.org",
      port: 587,
      secure: false,
      requireTLS: true,
      tls: { rejectUnauthorized: false },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
      auth: { user: "service-account", pass: "not a real password" },
    });
    expect(smtpOptions({ ...MAIL, auth: null })).not.toHaveProperty("auth");
  });

  test("can't be used by a test", () => {
    expect(() => createSmtpTransport(MAIL)).toThrow(
      "Tests can't use the SMTP transport",
    );
    expect(() => createSmtpTransport(MAIL, { NODE_ENV: "test" })).toThrow();
    expect(() => createSmtpTransport(MAIL, { VITEST: "true" })).toThrow();
  });

  test("is made outside tests, without connecting", () => {
    const transport = createSmtpTransport(MAIL, { NODE_ENV: "production" });
    transport.close();
  });
});
