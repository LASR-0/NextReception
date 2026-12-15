import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BackupStatus, ErrorResponse } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { seedSettings } from "../settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// Backups through the API (brief 4, G2; D88): your own, and anyone's for
// admins, refusing loops. Every person and place is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(),
  superUserEmails: new Set(),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  organisationThemeFile: null,
  signOutUrl: null,
  signOutCookies: null,
  dashboardDir: null,
  filesDir: "/unused-files",
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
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
// 10:00 am on 11 December in Brisbane.
const NOW = new Date("2026-12-11T00:00:00Z");

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
const people: Record<string, number> = {};
const person = (first: string) => people[first] ?? 0;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = await db.location.create({
    data: {
      hrtId: 1,
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  const department = await db.department.create({
    data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
  });
  let hrtId = 100;
  for (const first of ["Sam", "Bea", "Dan", "Old", "Xan", "Yas"]) {
    hrtId += 1;
    people[first] = (
      await db.person.create({
        data: {
          hrtId,
          firstName: first,
          lastName: "Example",
          legalFirstName: first,
          legalLastName: "Example",
          title: "Staff",
          departmentId: department.id,
          locationId: location.id,
          isActive: first !== "Old",
          derivedEmail: `${first.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  }
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: noSync,
    now: () => NOW,
  });
  server = createApp(config, { logger, api }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
});

const request = (method: string, path: string, email: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function status(response: Response): Promise<BackupStatus> {
  expect(response.status).toBe(200);
  return BackupStatus.parse(await response.json());
}

async function refused(response: Response) {
  expect(response.status).toBe(400);
  const { error } = ErrorResponse.parse(await response.json());
  return { message: error.message, rule: error.details?.[0]?.rule };
}

const setOwn = (email: string, backup: string | number) =>
  request("PUT", "/api/me/backup", email, {
    backupPersonId: typeof backup === "number" ? backup : person(backup),
  });

describe("your own backup", () => {
  test("starts as none, and is set", async () => {
    expect(
      await status(await request("GET", "/api/me/backup", "sam@example.org")),
    ).toEqual({
      personId: person("Sam"),
      backupPersonId: null,
      backupName: null,
    });
    expect(await status(await setOwn("sam@example.org", "Bea"))).toEqual({
      personId: person("Sam"),
      backupPersonId: person("Bea"),
      backupName: "Bea Example",
    });
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "person.backup_set", entityId: String(person("Sam")) },
    });
    expect(audit.actor).toBe("sam@example.org");
    expect(audit.details).toEqual({ backupPersonId: person("Bea") });
  });

  test("refuses a loop, however long", async () => {
    expect(await refused(await setOwn("bea@example.org", "Sam"))).toEqual({
      rule: "backup_loop",
      message:
        "That makes a loop: Sam Example's backups lead back to Bea Example.",
    });
    await status(await setOwn("bea@example.org", "Dan"));
    // Sam, Bea, Dan, and back to Sam.
    expect((await refused(await setOwn("dan@example.org", "Sam"))).rule).toBe(
      "backup_loop",
    );
    expect(
      (
        await db.person.findUniqueOrThrow({
          where: { id: person("Dan") },
          select: { backupPersonId: true },
        })
      ).backupPersonId,
    ).toBeNull();
  });

  test("refuses themselves, someone inactive and someone unknown", async () => {
    expect((await refused(await setOwn("dan@example.org", "Dan"))).rule).toBe(
      "backup_is_self",
    );
    expect((await refused(await setOwn("dan@example.org", "Old"))).rule).toBe(
      "backup_not_found",
    );
    expect((await refused(await setOwn("dan@example.org", 99999))).rule).toBe(
      "backup_not_found",
    );
    expect(
      (await request("PUT", "/api/me/backup", "dan@example.org", {})).status,
    ).toBe(400);
  });

  test("a loop elsewhere down the chain doesn't stop the check", async () => {
    // Set before loops were refused.
    await db.person.update({
      where: { id: person("Xan") },
      data: { backupPersonId: person("Yas") },
    });
    await db.person.update({
      where: { id: person("Yas") },
      data: { backupPersonId: person("Xan") },
    });
    expect(
      (await status(await setOwn("dan@example.org", "Xan"))).backupName,
    ).toBe("Xan Example");
  });

  test("is removed, once", async () => {
    expect(
      (
        await status(
          await request("DELETE", "/api/me/backup", "dan@example.org"),
        )
      ).backupPersonId,
    ).toBeNull();
    await request("DELETE", "/api/me/backup", "dan@example.org");
    expect(
      await db.auditEvent.count({
        where: {
          action: "person.backup_removed",
          entityId: String(person("Dan")),
        },
      }),
    ).toBe(1);
  });

  test("is for people in HRT only", async () => {
    expect(
      (await request("GET", "/api/me/backup", "admin@example.org")).status,
    ).toBe(403);
  });
});

describe("anyone's backup, for admins", () => {
  test("admins set and remove it, refusing loops as for anyone", async () => {
    const path = `/api/people/${String(person("Dan"))}/backup`;
    expect(
      (
        await status(
          await request("PUT", path, "admin@example.org", {
            backupPersonId: person("Xan"),
          }),
        )
      ).backupName,
    ).toBe("Xan Example");
    expect(
      (
        await refused(
          await request(
            "PUT",
            `/api/people/${String(person("Bea"))}/backup`,
            "admin@example.org",
            { backupPersonId: person("Sam") },
          ),
        )
      ).rule,
    ).toBe("backup_loop");
    expect(
      (await status(await request("DELETE", path, "admin@example.org")))
        .backupPersonId,
    ).toBeNull();
  });

  test("others can't, and an unknown person is not found", async () => {
    const path = `/api/people/${String(person("Dan"))}/backup`;
    expect((await request("GET", path, "sam@example.org")).status).toBe(403);
    expect(
      (await request("GET", "/api/people/99999/backup", "admin@example.org"))
        .status,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `/api/people/${String(person("Old"))}/backup`,
          "admin@example.org",
        )
      ).status,
    ).toBe(404);
  });
});
