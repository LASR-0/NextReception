import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ConfigError } from "./config.js";
import type { Database } from "./db.js";
import { createLogger } from "./logger.js";
import {
  readNumberSetting,
  readAlertRecipients,
  readSetting,
  readStateTimeZones,
  seedSettings,
} from "./settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// Each test gets its own empty, migrated database.
let testDb: TestDatabase;
let db: Database;
beforeEach(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
});
afterEach(async () => {
  await testDb.close();
});

const logLines: Record<string, unknown>[] = [];
const logger = createLogger({
  level: "debug",
  write: (line) => logLines.push(JSON.parse(line) as Record<string, unknown>),
});

async function problemsSeeding(env: NodeJS.ProcessEnv): Promise<string[]> {
  try {
    await seedSettings(db, env, logger);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error("expected seedSettings to fail");
}

const row = (key: string) => db.setting.findUniqueOrThrow({ where: { key } });

describe("seedSettings", () => {
  test("fills a setting from the environment the first time, normalised", async () => {
    await seedSettings(db, { EMAIL_DOMAIN: " Example.ORG " }, logger);
    expect(await row("EMAIL_DOMAIN")).toMatchObject({
      value: "example.org",
      updatedBy: "environment",
    });
    expect(await readSetting(db, "EMAIL_DOMAIN")).toBe("example.org");
  });

  test("keeps an admin's change when the API restarts", async () => {
    await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
    await db.setting.update({
      where: { key: "EMAIL_DOMAIN" },
      data: { value: "staff.example.org", updatedBy: "admin@example.org" },
    });

    logLines.length = 0;
    await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
    expect(await row("EMAIL_DOMAIN")).toMatchObject({
      value: "staff.example.org",
      updatedBy: "admin@example.org",
    });
    // The deployer is told why their variable made no difference.
    expect(logLines).toContainEqual(
      expect.objectContaining({
        msg: "Setting kept from the database, not the environment",
        setting: "EMAIL_DOMAIN",
      }),
    );
  });

  test("writes nothing when any setting has a problem", async () => {
    // STATE_TIME_ZONES has a default, but EMAIL_DOMAIN is missing.
    await problemsSeeding({});
    expect(await db.setting.count()).toBe(0);
  });

  test("says nothing when the environment matches the database", async () => {
    await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
    logLines.length = 0;
    await seedSettings(db, { EMAIL_DOMAIN: "EXAMPLE.org" }, logger);
    expect(logLines).toEqual([]);
  });

  test("needs no environment once the database has a value", async () => {
    await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
    await seedSettings(db, {}, logger);
    expect(await readSetting(db, "EMAIL_DOMAIN")).toBe("example.org");
  });

  test.each([
    ["unset", {}],
    ["empty", { EMAIL_DOMAIN: "  " }],
  ])("refuses to start with no value anywhere (%s)", async (_case, env) => {
    expect(await problemsSeeding(env)).toEqual(["EMAIL_DOMAIN is required"]);
    expect(await db.setting.count()).toBe(0);
  });

  test.each([
    "example",
    "@example.org",
    "example.org/staff",
    "-example.org",
    "exa mple.org",
  ])("refuses EMAIL_DOMAIN=%s without repeating it", async (value) => {
    const problems = await problemsSeeding({ EMAIL_DOMAIN: value });
    expect(problems).toEqual([
      "EMAIL_DOMAIN must be a domain like example.org",
    ]);
    expect(await db.setting.count()).toBe(0);
  });

  test("fills brief 4's settings from their defaults, or the environment's alert addresses", async () => {
    await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
    expect(await readSetting(db, "ALERT_EMAILS")).toBe("");
    expect(await readSetting(db, "DEVICE_OFFLINE_ALERT_MINUTES")).toBe("15");
    expect(await readSetting(db, "CLAIM_LINK_MINUTES")).toBe("180");
    expect(
      await readAlertRecipients(
        db,
        new Set(["b@example.org", "a@example.org"]),
      ),
    ).toEqual(["a@example.org", "b@example.org"]);
  });

  test("normalises ALERT_EMAILS, and refuses one that isn't a list of addresses", async () => {
    await seedSettings(
      db,
      {
        EMAIL_DOMAIN: "example.org",
        ALERT_EMAILS: " Ops@Example.org, it@example.org,ops@example.org, ",
      },
      logger,
    );
    expect(await readSetting(db, "ALERT_EMAILS")).toBe(
      "it@example.org,ops@example.org",
    );
    await db.setting.deleteMany();
    expect(
      await problemsSeeding({
        EMAIL_DOMAIN: "example.org",
        ALERT_EMAILS: "ops@example.org, nobody",
      }),
    ).toEqual(["ALERT_EMAILS item 2 isn't an email address"]);
  });

  test("refuses a bad value someone stored in the database", async () => {
    await db.setting.create({
      data: {
        key: "EMAIL_DOMAIN",
        value: "not a domain",
        updatedBy: "someone",
      },
    });
    expect(await problemsSeeding({ EMAIL_DOMAIN: "example.org" })).toEqual([
      "EMAIL_DOMAIN must be a domain like example.org (the value in the database)",
    ]);
  });
});

describe("readSetting", () => {
  test("fails loudly for a setting that was never filled in", async () => {
    await expect(readSetting(db, "EMAIL_DOMAIN")).rejects.toThrow(
      "Setting EMAIL_DOMAIN has no value",
    );
  });
});

describe("STATE_TIME_ZONES", () => {
  const seedWith = (zones?: string) =>
    seedSettings(
      db,
      {
        EMAIL_DOMAIN: "example.org",
        ...(zones === undefined ? {} : { STATE_TIME_ZONES: zones }),
      },
      logger,
    );

  test("defaults to Australia's states and territories", async () => {
    await seedWith();
    expect(await row("STATE_TIME_ZONES")).toMatchObject({
      updatedBy: "default",
    });
    expect(Object.fromEntries(await readStateTimeZones(db))).toEqual({
      ACT: "Australia/Sydney",
      NSW: "Australia/Sydney",
      NT: "Australia/Darwin",
      QLD: "Australia/Brisbane",
      SA: "Australia/Adelaide",
      TAS: "Australia/Hobart",
      VIC: "Australia/Melbourne",
      WA: "Australia/Perth",
    });
  });

  test("takes another map from the environment, tidied", async () => {
    await seedWith(
      '{ "wa": " australia/perth ", "Auckland": "Pacific/Auckland" }',
    );
    expect((await row("STATE_TIME_ZONES")).value).toBe(
      '{"AUCKLAND":"Pacific/Auckland","WA":"Australia/Perth"}',
    );
  });

  test.each([
    [
      "not JSON",
      "QLD=Australia/Brisbane",
      "must be a JSON object from each state to a time zone",
    ],
    [
      "a list",
      '["Australia/Brisbane"]',
      "must be a JSON object from each state to a time zone",
    ],
    ["an empty map", "{}", "STATE_TIME_ZONES must list at least one state"],
    [
      "a zone that doesn't exist",
      '{"QLD":"Australia/Atlantis"}',
      "STATE_TIME_ZONES gives QLD a time zone that doesn't exist",
    ],
    [
      "a zone that isn't text",
      '{"QLD":10}',
      "STATE_TIME_ZONES gives QLD a time zone that doesn't exist",
    ],
    [
      "a state twice",
      '{"qld":"Australia/Brisbane","QLD":"Australia/Brisbane"}',
      "STATE_TIME_ZONES lists QLD twice",
    ],
  ])("refuses %s", async (_case, zones, message) => {
    const problems = await problemsSeeding({
      EMAIL_DOMAIN: "example.org",
      STATE_TIME_ZONES: zones,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(message);
  });
});

describe("whole-number settings", () => {
  test("default to brief 3's placeholders (D64, D74, D77)", async () => {
    await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
    expect(await readNumberSetting(db, "VISIT_RETENTION_DAYS")).toBe(365);
    expect(await readNumberSetting(db, "PHOTO_RETENTION_DAYS")).toBe(183);
    expect(await readNumberSetting(db, "DEVICE_ONLINE_MINUTES")).toBe(3);
  });

  test("take a value from the environment, tidied", async () => {
    await seedSettings(
      db,
      { EMAIL_DOMAIN: "example.org", PHOTO_RETENTION_DAYS: " 090 " },
      logger,
    );
    expect((await row("PHOTO_RETENTION_DAYS")).value).toBe("90");
  });

  test.each([
    [
      "VISIT_RETENTION_DAYS",
      "a year",
      "VISIT_RETENTION_DAYS must be a whole number",
    ],
    [
      "VISIT_RETENTION_DAYS",
      "1.5",
      "VISIT_RETENTION_DAYS must be a whole number",
    ],
    ["PHOTO_RETENTION_DAYS", "0", "PHOTO_RETENTION_DAYS must be at least 1"],
    [
      "PHOTO_RETENTION_DAYS",
      "3651",
      "PHOTO_RETENTION_DAYS must be at most 3650",
    ],
    ["DEVICE_ONLINE_MINUTES", "1", "DEVICE_ONLINE_MINUTES must be at least 2"],
    ["DEVICE_ONLINE_MINUTES", "61", "DEVICE_ONLINE_MINUTES must be at most 60"],
  ])("refuse %s of %s", async (key, value, problem) => {
    await expect(
      seedSettings(db, { EMAIL_DOMAIN: "example.org", [key]: value }, logger),
    ).rejects.toMatchObject({ problems: [problem] });
  });
});
