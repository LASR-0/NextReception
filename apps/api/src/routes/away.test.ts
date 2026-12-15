import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AwayStatus, ErrorResponse } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { loadRoutingDirectory } from "../routing.js";
import { seedSettings } from "../settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// Away periods through the API (brief 4, G1; D91): your own, and anyone's
// for admins. Every person and place is invented.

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
  for (const first of ["Sam", "Bea"]) {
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
          isActive: true,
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

async function status(response: Response): Promise<AwayStatus> {
  expect(response.status).toBe(200);
  return AwayStatus.parse(await response.json());
}

const ruleOf = async (response: Response) => {
  expect(response.status).toBe(400);
  return ErrorResponse.parse(await response.json()).error.details?.[0];
};

describe("your own away period", () => {
  test("starts as none, is set and replaced, and routing passes you by", async () => {
    expect(
      await status(await request("GET", "/api/me/away", "sam@example.org")),
    ).toEqual({
      personId: person("Sam"),
      away: null,
    });

    const set = await status(
      await request("PUT", "/api/me/away", "sam@example.org", {
        firstDay: "2026-12-11",
        lastDay: "2026-12-12",
      }),
    );
    expect(set.away).toEqual({
      firstDay: "2026-12-11",
      lastDay: "2026-12-12",
      setVia: "DASHBOARD",
      setBy: "sam@example.org",
    });
    expect(
      (await loadRoutingDirectory(db, NOW)).people.get(person("Sam"))?.away,
    ).toBe(true);
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "person.away_set", entityId: String(person("Sam")) },
    });
    expect(audit.actor).toBe("sam@example.org");
    expect(audit.details).toEqual({
      firstDay: "2026-12-11",
      lastDay: "2026-12-12",
      setVia: "DASHBOARD",
    });

    // One at a time: a new one replaces it. Up to 90 days ahead.
    const replaced = await status(
      await request("PUT", "/api/me/away", "sam@example.org", {
        firstDay: "2026-12-20",
        lastDay: "2027-03-11",
      }),
    );
    expect(replaced.away?.firstDay).toBe("2026-12-20");
    expect(await db.awayPeriod.count()).toBe(1);
    expect(
      (await loadRoutingDirectory(db, NOW)).people.get(person("Sam"))?.away,
    ).toBe(false);
  });

  test("refuses the past, a last day before the first, and past 90 days", async () => {
    const put = (firstDay: string, lastDay: string) =>
      request("PUT", "/api/me/away", "sam@example.org", { firstDay, lastDay });
    expect(await ruleOf(await put("2026-12-10", "2026-12-12"))).toEqual({
      path: "firstDay",
      rule: "away_in_past",
    });
    expect(await ruleOf(await put("2026-12-12", "2026-12-11"))).toEqual({
      path: "lastDay",
      rule: "last_before_first",
    });
    expect(await ruleOf(await put("2026-12-11", "2027-03-12"))).toEqual({
      path: "lastDay",
      rule: "too_far_ahead",
    });
    expect((await ruleOf(await put("2026-02-30", "2026-12-12")))?.rule).toBe(
      "calendar_date",
    );
  });

  test("is ended now, once", async () => {
    const ended = await status(
      await request("DELETE", "/api/me/away", "sam@example.org"),
    );
    expect(ended.away).toBeNull();
    await request("DELETE", "/api/me/away", "sam@example.org");
    expect(
      await db.auditEvent.count({
        where: { action: "person.away_ended", entityId: String(person("Sam")) },
      }),
    ).toBe(1);
  });

  test("one that has ended isn't given", async () => {
    await db.awayPeriod.create({
      data: {
        personId: person("Sam"),
        firstDay: "2026-12-01",
        lastDay: "2026-12-10",
        setVia: "DASHBOARD",
        setBy: "sam@example.org",
      },
    });
    expect(
      (await status(await request("GET", "/api/me/away", "sam@example.org")))
        .away,
    ).toBeNull();
    await db.awayPeriod.deleteMany();
  });

  test("is for people in HRT only", async () => {
    expect(
      (await request("GET", "/api/me/away", "admin@example.org")).status,
    ).toBe(403);
  });

  test("a change from another site is refused", async () => {
    const response = await fetch(`${base}/api/me/away`, {
      method: "DELETE",
      headers: {
        "X-Proxy-Secret": config.proxySecret,
        "X-User-Email": "sam@example.org",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(response.status).toBe(403);
  });
});

describe("anyone's away period, for admins", () => {
  test("admins set and end it", async () => {
    const path = `/api/people/${String(person("Bea"))}/away`;
    const set = await status(
      await request("PUT", path, "admin@example.org", {
        firstDay: "2026-12-11",
        lastDay: "2026-12-11",
      }),
    );
    expect(set.away?.setBy).toBe("admin@example.org");
    expect(
      (await status(await request("GET", path, "admin@example.org"))).away
        ?.lastDay,
    ).toBe("2026-12-11");
    expect(
      (await status(await request("DELETE", path, "admin@example.org"))).away,
    ).toBeNull();
  });

  test("others can't, and an unknown person is not found", async () => {
    const path = `/api/people/${String(person("Bea"))}/away`;
    expect((await request("GET", path, "sam@example.org")).status).toBe(403);
    expect(
      (
        await request("PUT", path, "sam@example.org", {
          firstDay: "2026-12-11",
          lastDay: "2026-12-11",
        })
      ).status,
    ).toBe(403);
    expect(
      (await request("GET", "/api/people/99999/away", "admin@example.org"))
        .status,
    ).toBe(404);
  });
});
