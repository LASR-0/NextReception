import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ErrorResponse, Settings } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import {
  readNumberSetting,
  readOnOffSetting,
  seedSettings,
} from "../settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// The settings admins can change (brief 3, F1), through the whole app, as
// a browser reaches it through Caddy.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(["warden@example.org"]),
  superUserEmails: new Set(["super@example.org"]),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  dashboardDir: null,
  filesDir: "/unused-files",
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
};
const logger = createLogger({ level: "error", write: () => undefined });
const noSync = {
  runNow: () => false,
  status: () =>
    Promise.resolve({
      running: false,
      runningSince: null,
      lastSucceededAt: null,
      lastRun: null,
    }),
};

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: noSync,
  });
  server = createApp(config, { logger, api }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
});

// A request as Caddy passes it on, from this person's dashboard.
const request = (
  method: string,
  body?: unknown,
  {
    email = "admin@example.org",
    site = "same-origin",
  }: { email?: string; site?: string } = {},
) =>
  fetch(`${base}/api/settings`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": site,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function settings(): Promise<Settings> {
  const response = await request("GET");
  expect(response.status).toBe(200);
  return Settings.parse(await response.json());
}

async function patched(body: unknown): Promise<Settings> {
  const response = await request("PATCH", body);
  expect(response.status).toBe(200);
  return Settings.parse(await response.json());
}

const events = () =>
  db.auditEvent.findMany({
    where: { action: "setting.updated" },
    orderBy: { id: "asc" },
  });

describe("GET /api/settings", () => {
  test("gives the settings admins can change, starting from their defaults", async () => {
    const response = await request("GET");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    // Exactly these, and nothing else from the Setting table.
    expect(await response.json()).toEqual({
      visitRetentionDays: 365,
      photoRetentionDays: 183,
      deviceOnlineMinutes: 3,
      showJobTitles: true,
    });
  });
});

describe("PATCH /api/settings", () => {
  test("changes the settings sent, recording an event for each, and leaves the rest", async () => {
    const before = await events();
    expect(
      await patched({ visitRetentionDays: 400, deviceOnlineMinutes: 5 }),
    ).toEqual({
      visitRetentionDays: 400,
      photoRetentionDays: 183,
      deviceOnlineMinutes: 5,
      showJobTitles: true,
    });
    expect(await settings()).toMatchObject({ visitRetentionDays: 400 });
    // What the sign-in and the device list read.
    expect(await readNumberSetting(db, "VISIT_RETENTION_DAYS")).toBe(400);
    expect(
      await db.setting.findUniqueOrThrow({
        where: { key: "DEVICE_ONLINE_MINUTES" },
      }),
    ).toMatchObject({ value: "5", updatedBy: "admin@example.org" });

    const recorded = (await events()).slice(before.length);
    expect(recorded).toMatchObject([
      {
        actor: "admin@example.org",
        entity: "Setting",
        entityId: "VISIT_RETENTION_DAYS",
        summary: "VISIT_RETENTION_DAYS changed from 365 to 400",
        details: { from: 365, to: 400 },
      },
      {
        actor: "admin@example.org",
        entity: "Setting",
        entityId: "DEVICE_ONLINE_MINUTES",
        summary: "DEVICE_ONLINE_MINUTES changed from 3 to 5",
        details: { from: 3, to: 5 },
      },
    ]);
  });

  test("switches job titles off and on again (D78)", async () => {
    const before = await events();
    expect(await patched({ showJobTitles: false })).toMatchObject({
      showJobTitles: false,
    });
    // What the host search reads.
    expect(await readOnOffSetting(db, "KIOSK_SHOW_JOB_TITLES")).toBe(false);
    await patched({ showJobTitles: true });
    expect((await events()).slice(before.length)).toMatchObject([
      {
        entityId: "KIOSK_SHOW_JOB_TITLES",
        summary: "KIOSK_SHOW_JOB_TITLES changed from true to false",
        details: { from: true, to: false },
      },
      { details: { from: false, to: true } },
    ]);
  });

  test("records nothing when nothing changes", async () => {
    const current = await settings();
    const before = await events();
    expect(await patched({})).toEqual(current);
    expect(
      await patched({ photoRetentionDays: current.photoRetentionDays }),
    ).toEqual(current);
    expect(await events()).toEqual(before);
  });

  test("refuses a value out of range, of the wrong kind, or a setting it doesn't know, changing nothing", async () => {
    const current = await settings();
    const before = await events();
    for (const [body, path] of [
      [{ visitRetentionDays: 0 }, "visitRetentionDays"],
      [{ photoRetentionDays: 3651 }, "photoRetentionDays"],
      [{ deviceOnlineMinutes: 1 }, "deviceOnlineMinutes"],
      [{ deviceOnlineMinutes: 61 }, "deviceOnlineMinutes"],
      [{ deviceOnlineMinutes: 2.5 }, "deviceOnlineMinutes"],
      [{ visitRetentionDays: "400" }, "visitRetentionDays"],
      [{ showJobTitles: "false" }, "showJobTitles"],
      [{ visitRetentionDays: 400, EMAIL_DOMAIN: "example.com" }, ""],
    ] as const) {
      const response = await request("PATCH", body);
      expect(response.status).toBe(400);
      const { error } = ErrorResponse.parse(await response.json());
      if (path !== "") {
        expect(error.details?.map((d) => d.path)).toEqual([path]);
      }
    }
    expect(await settings()).toEqual(current);
    expect(await events()).toEqual(before);
  });
});

describe("who can use the settings routes", () => {
  test("only admins: everyone else gets 403, super users and wardens included, and nothing changes", async () => {
    const current = await settings();
    for (const email of [
      "staff@example.org",
      "super@example.org",
      "warden@example.org",
    ]) {
      expect((await request("GET", undefined, { email })).status).toBe(403);
      expect(
        (await request("PATCH", { visitRetentionDays: 10 }, { email })).status,
      ).toBe(403);
    }
    expect(await settings()).toEqual(current);
  });

  test("a change from another site is refused (the CSRF check)", async () => {
    const current = await settings();
    const response = await request(
      "PATCH",
      { visitRetentionDays: 10 },
      { site: "cross-site" },
    );
    expect(response.status).toBe(403);
    expect(await settings()).toEqual(current);
  });
});
