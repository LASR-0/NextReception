import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { seedSettings, writeSetting } from "../settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import {
  STAND_IN_KEY,
  type StandInHrt,
  startStandInHrt,
} from "../test-support/stand-in-hrt.js";
import { createHrtClient } from "./client.js";
import { RETRY_AFTER_MS, SYNC_EVERY_MS, createSyncRunner } from "./runner.js";

let hrt: StandInHrt;
beforeAll(async () => {
  hrt = await startStandInHrt();
});
afterAll(async () => {
  await hrt.close();
});

let testDb: TestDatabase;
let db: Database;
const logger = createLogger({ level: "error", write: () => undefined });
let clock = new Date("2026-12-01T00:00:00.000Z");

beforeEach(async () => {
  hrt.reset();
  clock = new Date("2026-12-01T00:00:00.000Z");
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
});
afterEach(async () => {
  await testDb.close();
});

const runner = () =>
  createSyncRunner({
    db,
    client: createHrtClient({ baseUrl: hrt.url, apiKey: STAND_IN_KEY }),
    logger,
    now: () => clock,
  });
const syncsRun = () =>
  hrt.requests.filter((r) => r.path === "/api/users").length;
const later = (ms: number) => new Date(clock.getTime() + ms);

describe("one sync at a time", () => {
  test("a second start while one runs is refused, and only one sync runs", async () => {
    hrt.answer("/api/users", { delayMs: 100, body: [] });
    const sync = runner();
    expect(sync.runNow("admin@example.org")).toBe(true);
    expect(sync.runNow("admin@example.org")).toBe(false);
    expect((await sync.status()).running).toBe(true);
    await sync.idle();
    expect(syncsRun()).toBe(1);
    expect(sync.runNow()).toBe(true);
    await sync.idle();
    expect(syncsRun()).toBe(2);
  });
});

describe("status", () => {
  test("is empty before any sync", async () => {
    expect(await runner().status()).toEqual({
      running: false,
      runningSince: null,
      lastSucceededAt: null,
      lastRun: null,
    });
  });

  test("says when it's running, then how the last run went and who started it", async () => {
    hrt.answer("/api/users", { delayMs: 100, body: [] });
    const sync = runner();
    sync.runNow("admin@example.org");
    expect(await sync.status()).toMatchObject({
      running: true,
      runningSince: clock.toISOString(),
    });
    await sync.idle();
    expect(await sync.status()).toMatchObject({
      running: false,
      lastSucceededAt: clock.toISOString(),
      lastRun: {
        at: expect.any(String) as unknown,
        succeeded: true,
        by: "admin@example.org",
        summary: expect.stringContaining("Synced from HRT") as unknown,
      },
    });
  });

  test("shows a failure's reason, and keeps the last success", async () => {
    const sync = runner();
    sync.runNow();
    await sync.idle();
    hrt.answer("/api/users", { status: 429, body: {} });
    sync.runNow();
    await sync.idle();
    expect(await sync.status()).toMatchObject({
      lastSucceededAt: clock.toISOString(),
      lastRun: {
        succeeded: false,
        by: "system",
        summary:
          "The HRT sync failed, so nothing was changed. HRT's daily limit for this key is used up.",
      },
    });
  });

  test("survives a restart: a new runner reads the last run from the audit log", async () => {
    const first = runner();
    first.runNow();
    await first.idle();
    expect((await runner().status()).lastRun).toMatchObject({
      succeeded: true,
    });
  });
});

describe("a failed sync's alert (D92)", () => {
  test("is raised with the reason and message after a failure, never after a success", async () => {
    const raised: { reason: string; message: string }[] = [];
    const sync = createSyncRunner({
      db,
      client: createHrtClient({ baseUrl: hrt.url, apiKey: STAND_IN_KEY }),
      logger,
      onFailed: (failure) => {
        raised.push(failure);
        return Promise.resolve();
      },
      now: () => clock,
    });
    sync.runNow();
    await sync.idle();
    expect(raised).toEqual([]);
    hrt.answer("/api/users", { status: 429, body: {} });
    sync.runNow();
    await sync.idle();
    expect(raised).toEqual([
      {
        reason: "rate_limited",
        message: expect.stringContaining(
          "HRT's daily limit for this key is used up.",
        ) as unknown,
      },
    ]);
  });

  test("one that can't be raised is logged, and the runner carries on", async () => {
    const lines: string[] = [];
    const sync = createSyncRunner({
      db,
      client: createHrtClient({ baseUrl: hrt.url, apiKey: STAND_IN_KEY }),
      logger: createLogger({
        level: "error",
        write: (line) => lines.push(line),
      }),
      onFailed: () => Promise.reject(new Error("no database")),
      now: () => clock,
    });
    hrt.answer("/api/users", { status: 429, body: {} });
    sync.runNow();
    await sync.idle();
    expect(
      lines.map((line) => (JSON.parse(line) as { msg: string }).msg),
    ).toContain("Couldn't raise the alert for a failed HRT sync");
    expect(sync.runNow()).toBe(true);
    await sync.idle();
  });
});

describe("the schedule (D29)", () => {
  test("syncs at startup when there has never been a sync", async () => {
    const sync = runner();
    await sync.checkSchedule();
    await sync.idle();
    expect(syncsRun()).toBe(1);
  });

  test("doesn't sync again within 24 hours of a success", async () => {
    await writeSetting(
      db,
      "HRT_LAST_SYNC_SUCCEEDED_AT",
      later(1 - SYNC_EVERY_MS).toISOString(),
      "system",
    );
    const sync = runner();
    await sync.checkSchedule();
    await sync.idle();
    expect(syncsRun()).toBe(0);
  });

  test("syncs once the last success is 24 hours old", async () => {
    await writeSetting(
      db,
      "HRT_LAST_SYNC_SUCCEEDED_AT",
      later(-SYNC_EVERY_MS).toISOString(),
      "system",
    );
    const sync = runner();
    await sync.checkSchedule();
    await sync.idle();
    expect(syncsRun()).toBe(1);
  });

  test("after a failure, waits 6 hours before trying again", async () => {
    hrt.answer("/api/users", { status: 500, body: {} });
    const sync = runner();
    await sync.checkSchedule();
    await sync.idle();
    clock = later(RETRY_AFTER_MS - 1);
    await sync.checkSchedule();
    await sync.idle();
    expect(syncsRun()).toBe(1);
    clock = later(1);
    await sync.checkSchedule();
    await sync.idle();
    expect(syncsRun()).toBe(2);
  });

  test("doesn't start a second sync while one is running", async () => {
    hrt.answer("/api/users", { delayMs: 100, body: [] });
    const sync = runner();
    sync.runNow();
    await sync.checkSchedule();
    await sync.idle();
    expect(syncsRun()).toBe(1);
  });

  test("stop waits for a running sync to finish", async () => {
    hrt.answer("/api/users", { delayMs: 100, body: [] });
    const sync = runner();
    sync.runNow();
    await sync.stop();
    expect((await sync.status()).running).toBe(false);
    expect(await db.auditEvent.count()).toBe(1);
  });
});
