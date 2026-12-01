import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SYSTEM_ACTOR, recordAudit } from "./audit.js";
import type { Database } from "./db.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// Each test gets its own empty, migrated database. The change being audited
// is a setting's value, the simplest table to write.
let testDb: TestDatabase;
let db: Database;
beforeEach(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
});
afterEach(async () => {
  await testDb.close();
});

const change = (client: Pick<Database, "setting">) =>
  client.setting.create({
    data: {
      key: "EMAIL_DOMAIN",
      value: "example.org",
      updatedBy: SYSTEM_ACTOR,
    },
  });

const synced = {
  actor: SYSTEM_ACTOR,
  action: "hrt.sync.succeeded" as const,
  summary: "Synced from HRT: 3 people added",
  details: { added: 3, updated: 0, deactivated: 0, durationMs: 120 },
};

describe("recordAudit", () => {
  test("records who, when, what and a summary", async () => {
    const before = Date.now();
    await recordAudit(db, {
      ...synced,
      entity: "Setting",
      entityId: "EMAIL_DOMAIN",
    });
    const [event] = await db.auditEvent.findMany();
    expect(event).toMatchObject({
      actor: "system",
      action: "hrt.sync.succeeded",
      entity: "Setting",
      entityId: "EMAIL_DOMAIN",
      summary: "Synced from HRT: 3 people added",
      details: { added: 3, updated: 0, deactivated: 0, durationMs: 120 },
    });
    expect(event?.at.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(event?.at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  test("stores a numeric row id as text, and leaves out what isn't given", async () => {
    await recordAudit(db, {
      ...synced,
      entity: "Person",
      entityId: 42,
      details: undefined,
    });
    await recordAudit(db, { ...synced, details: undefined });
    const events = await db.auditEvent.findMany({ orderBy: { id: "asc" } });
    expect(events.map((e) => [e.entity, e.entityId, e.details])).toEqual([
      ["Person", "42", null],
      [null, null, null],
    ]);
  });

  test("saves the change and its event together", async () => {
    await db.$transaction(async (tx) => {
      await change(tx);
      await recordAudit(tx, synced);
    });
    expect(await db.setting.count()).toBe(1);
    expect(await db.auditEvent.count()).toBe(1);
  });

  test("undoes the event with the change when the transaction fails", async () => {
    await expect(
      db.$transaction(async (tx) => {
        await change(tx);
        await recordAudit(tx, synced);
        throw new Error("HRT stopped answering");
      }),
    ).rejects.toThrow("HRT stopped answering");
    expect(await db.setting.count()).toBe(0);
    expect(await db.auditEvent.count()).toBe(0);
  });

  test("keeps a failure's event, recorded after its transaction rolled back", async () => {
    try {
      await db.$transaction(async (tx) => {
        await change(tx);
        throw new Error("HRT stopped answering");
      });
    } catch (error) {
      await recordAudit(db, {
        actor: SYSTEM_ACTOR,
        action: "hrt.sync.failed",
        summary: "The HRT sync failed; nothing was changed",
        details: { error: (error as Error).message },
      });
    }
    expect(await db.setting.count()).toBe(0);
    expect(await db.auditEvent.findMany()).toEqual([
      expect.objectContaining({
        action: "hrt.sync.failed",
        details: { error: "HRT stopped answering" },
      }),
    ]);
  });

  test.each([
    ["no actor", { actor: "  " }, "An audit event needs an actor"],
    ["no summary", { summary: " " }, "a summary of 1 to 500 characters"],
    [
      "a summary that's too long",
      { summary: "x".repeat(501) },
      "a summary of 1 to 500 characters",
    ],
  ])("refuses an event with %s", async (_case, change, message) => {
    await expect(recordAudit(db, { ...synced, ...change })).rejects.toThrow(
      message,
    );
    expect(await db.auditEvent.count()).toBe(0);
  });

  test("trims the actor and summary", async () => {
    await recordAudit(db, {
      ...synced,
      actor: " admin@example.org ",
      summary: "  Changed the email domain  ",
    });
    expect(await db.auditEvent.findFirst()).toMatchObject({
      actor: "admin@example.org",
      summary: "Changed the email domain",
    });
  });
});
