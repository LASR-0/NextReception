import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { Database } from "./db.js";
import { MemoryTransport, createEmailChannel } from "./email.js";
import type { Notification } from "./generated/prisma/client.js";
import { createLogger } from "./logger.js";
import {
  type Compose,
  MAX_ATTEMPTS,
  RELAY_ALERT_TRIES_FOR_MS,
  createOutbox,
} from "./outbox.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// The outbox worker (brief 4, B2; D98), against a migrated database and the
// memory transport. Every address is invented.

let testDb: TestDatabase;
let db: Database;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
});
afterAll(async () => {
  await testDb.close();
});
beforeEach(async () => {
  await db.notification.deleteMany();
});

const MINUTE = 60_000;
const start = new Date("2026-12-11T00:00:00Z");

function setup(
  options: {
    compose?: Compose;
  } = {},
) {
  let clock = start.getTime();
  const lines: Record<string, unknown>[] = [];
  const transport = new MemoryTransport();
  const failed: Notification[] = [];
  const outbox = createOutbox({
    db,
    channels: {
      EMAIL: createEmailChannel({
        transport,
        from: { name: "Example Reception", address: "reception@example.org" },
        redirectTo: null,
      }),
    },
    compose:
      options.compose ??
      ((n) =>
        Promise.resolve({
          to: n.toEmail,
          subject: `Subject for ${String(n.id)}`,
          text: "Text",
          html: "<p>Text</p>",
        })),
    logger: createLogger({
      level: "debug",
      write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    }),
    onFailed: (n) => {
      failed.push(n);
      return Promise.resolve();
    },
    now: () => new Date(clock),
  });
  return {
    outbox,
    transport,
    failed,
    lines,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const queue = (toEmail = "sam.example@example.org") =>
  db.notification.create({
    data: {
      kind: "ADMIN_ALERT",
      alertKind: "HRT_SYNC_FAILED",
      toEmail,
      nextAttemptAt: start,
      createdAt: start,
    },
  });

const reload = (id: number) =>
  db.notification.findUniqueOrThrow({ where: { id } });

describe("the outbox", () => {
  test("sends a queued notification once, and records it", async () => {
    const { outbox, transport } = setup();
    const n = await queue();
    await outbox.runOnce();
    await outbox.runOnce();
    expect(transport.sent.map((m) => m.to)).toEqual([
      "sam.example@example.org",
    ]);
    expect(await reload(n.id)).toMatchObject({
      status: "SENT",
      attempts: 1,
      sentAt: start,
      error: null,
    });
  });

  test("sends in the order queued, each to its own address", async () => {
    const { outbox, transport } = setup();
    await queue("first@example.org");
    await queue("second@example.org");
    await outbox.runOnce();
    expect(transport.sent.map((m) => m.to)).toEqual([
      "first@example.org",
      "second@example.org",
    ]);
  });

  test("waits until a notification is due", async () => {
    const { outbox, transport } = setup();
    await db.notification.create({
      data: {
        kind: "ADMIN_ALERT",
        toEmail: "later@example.org",
        nextAttemptAt: new Date(start.getTime() + MINUTE),
      },
    });
    await outbox.runOnce();
    expect(transport.sent).toEqual([]);
  });

  test("retries a transport failure after 1, 2, 4 and 8 minutes, then fails it for good with one alert", async () => {
    const { outbox, transport, failed, advance } = setup();
    const n = await queue();
    transport.failNext(MAX_ATTEMPTS);

    const waits = [1, 2, 4, 8];
    await outbox.runOnce();
    for (const [index, minutes] of waits.entries()) {
      expect(await reload(n.id)).toMatchObject({
        status: "QUEUED",
        attempts: index + 1,
        error: "Connection refused",
        nextAttemptAt: new Date(
          start.getTime() +
            waits.slice(0, index + 1).reduce((a, b) => a + b, 0) * MINUTE,
        ),
      });
      // Not a moment early.
      advance(minutes * MINUTE - 1);
      await outbox.runOnce();
      expect((await reload(n.id)).attempts).toBe(index + 1);
      advance(1);
      await outbox.runOnce();
    }

    expect(await reload(n.id)).toMatchObject({
      status: "FAILED",
      attempts: 5,
      error: "Connection refused",
      sentAt: null,
    });
    expect(failed.map((f) => f.id)).toEqual([n.id]);
    advance(60 * MINUTE);
    await outbox.runOnce();
    expect(transport.sent).toEqual([]);
    expect(failed).toHaveLength(1);
  });

  test("sends on a retry once the relay is back", async () => {
    const { outbox, transport, advance } = setup();
    const n = await queue();
    transport.failNext(2);
    await outbox.runOnce();
    advance(MINUTE);
    await outbox.runOnce();
    advance(2 * MINUTE);
    await outbox.runOnce();
    expect(transport.sent).toHaveLength(1);
    expect(await reload(n.id)).toMatchObject({
      status: "SENT",
      attempts: 3,
      error: null,
    });
  });

  test("keeps trying the emails-failing alert every 8 minutes for a day, so it goes once the relay is back", async () => {
    const { outbox, transport, failed, advance } = setup();
    const n = await db.notification.create({
      data: {
        kind: "ADMIN_ALERT",
        alertKind: "EMAILS_FAILING",
        toEmail: "admin@example.org",
        nextAttemptAt: start,
        createdAt: start,
      },
    });
    transport.failNext(MAX_ATTEMPTS + 2);
    await outbox.runOnce();
    for (const minutes of [1, 2, 4, 8, 8, 8, 8]) {
      advance(minutes * MINUTE);
      await outbox.runOnce();
    }
    expect(await reload(n.id)).toMatchObject({
      status: "SENT",
      attempts: MAX_ATTEMPTS + 3,
    });
    expect(failed).toEqual([]);
  });

  test("gives up on the emails-failing alert after a day", async () => {
    const { outbox, transport, failed, advance } = setup();
    const n = await db.notification.create({
      data: {
        kind: "ADMIN_ALERT",
        alertKind: "EMAILS_FAILING",
        toEmail: "admin@example.org",
        nextAttemptAt: start,
        createdAt: start,
        attempts: 40,
      },
    });
    advance(RELAY_ALERT_TRIES_FOR_MS - 1);
    transport.failNext(2);
    await outbox.runOnce();
    expect((await reload(n.id)).status).toBe("QUEUED");
    advance(8 * MINUTE);
    await outbox.runOnce();
    expect(await reload(n.id)).toMatchObject({
      status: "FAILED",
      attempts: 42,
    });
    expect(failed.map((f) => f.id)).toEqual([n.id]);
  });

  test("sends again one a stop cut off mid-send, at startup", async () => {
    const { outbox, transport } = setup();
    const n = await db.notification.update({
      where: { id: (await queue()).id },
      data: { status: "SENDING", attempts: 1 },
    });
    await outbox.runOnce();
    expect(transport.sent).toEqual([]);
    await outbox.start();
    await outbox.stop();
    expect(transport.sent).toHaveLength(1);
    expect(await reload(n.id)).toMatchObject({ status: "SENT", attempts: 2 });
  });

  test("never sends one twice when two runs overlap", async () => {
    const first = setup();
    const second = setup();
    await queue();
    await Promise.all([first.outbox.runOnce(), second.outbox.runOnce()]);
    expect(first.transport.sent.length + second.transport.sent.length).toBe(1);
  });

  test("runs again straight after a wake that came mid-run", async () => {
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const { outbox, transport } = setup({
      compose: async (n) => {
        calls += 1;
        if (calls === 1) await blocked;
        return { to: n.toEmail, subject: "S", text: "T", html: "<p>T</p>" };
      },
    });
    await queue("first@example.org");
    const running = outbox.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await queue("second@example.org");
    outbox.wake();
    release();
    await running;
    expect(transport.sent.map((m) => m.to)).toEqual([
      "first@example.org",
      "second@example.org",
    ]);
  });

  test("skips one with nothing left to say, sending nothing", async () => {
    const { outbox, transport, failed } = setup({
      compose: () => Promise.resolve(null),
    });
    const n = await queue();
    await outbox.runOnce();
    expect(transport.sent).toEqual([]);
    expect(failed).toEqual([]);
    expect(await reload(n.id)).toMatchObject({ status: "SKIPPED" });
  });

  test("fails one it can't build at once, without retrying", async () => {
    const { outbox, transport, failed } = setup({
      compose: () => Promise.reject(new Error("The visit is gone")),
    });
    const n = await queue();
    await outbox.runOnce();
    expect(transport.sent).toEqual([]);
    expect(await reload(n.id)).toMatchObject({
      status: "FAILED",
      attempts: 1,
      error: "Couldn't build the message: The visit is gone",
    });
    expect(failed.map((f) => f.id)).toEqual([n.id]);
  });

  test("logs by id, kind and status, never an address, a subject or the relay's message", async () => {
    const { outbox, transport, lines, advance } = setup();
    await queue("secret.person@example.org");
    const smtpError = Object.assign(
      new Error("550 5.1.1 <secret.person@example.org>: Recipient rejected"),
      { code: "EENVELOPE", responseCode: 550, command: "RCPT TO" },
    );
    transport.failNext(1, smtpError);
    await outbox.runOnce();
    advance(MINUTE);
    await outbox.runOnce();

    const logged = JSON.stringify(lines);
    expect(logged).not.toContain("secret.person");
    expect(logged).not.toContain("Subject for");
    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: "Notification not sent yet",
        kind: "ADMIN_ALERT",
        attempt: 1,
        errorCode: "EENVELOPE",
        responseCode: 550,
        command: "RCPT TO",
      }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({ msg: "Notification sent", attempt: 2 }),
    );
  });

  test("marks the final failure as an alert line", async () => {
    const { outbox, transport, lines, advance } = setup();
    await queue();
    transport.failNext(MAX_ATTEMPTS);
    for (const minutes of [0, 1, 2, 4, 8]) {
      advance(minutes * MINUTE);
      await outbox.runOnce();
    }
    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: "Notification failed",
        alert: "notification_failed",
        attempt: 5,
      }),
    );
  });
});
