import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ConfigError } from "./config.js";
import type { Database } from "./db.js";
import { createLogger } from "./logger.js";
import { readSetting, seedSettings } from "./settings.js";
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
