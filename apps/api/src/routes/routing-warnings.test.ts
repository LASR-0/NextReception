import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { RoutingWarnings, type SetupRecipient } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { publishSite } from "../publish.js";
import { routingWarnings } from "../routing-warnings.js";
import { seedSettings } from "../settings.js";
import { exportSiteSetup, importSiteSetup } from "../site-setup.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// Where emails would reach nobody now (brief 4, C3), from a published site.
// Every person, place and address is invented.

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

// 11 December in Perth.
const NOW = new Date("2026-12-11T02:00:00Z");

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let siteId = 0;
const people: Record<string, number> = {};
const departments: Record<string, number> = {};
let buttons: Record<string, number> = {};

const person = (first: string) => people[first] ?? 0;
const fallback = (email: string): SetupRecipient => ({
  kind: "PERSON",
  email,
  role: "FALLBACK",
});

async function setAway(first: string, away: boolean) {
  if (away) {
    await db.awayPeriod.create({
      data: {
        personId: person(first),
        firstDay: "2026-12-11",
        lastDay: "2026-12-11",
        setVia: "DASHBOARD",
        setBy: "admin@example.org",
      },
    });
  } else {
    await db.awayPeriod.delete({ where: { personId: person(first) } });
  }
}

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = await db.location.create({
    data: {
      hrtId: 1,
      name: "Example West",
      state: "WA",
      timezone: "Australia/Perth",
      isActive: true,
      syncedAt,
    },
  });
  siteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: location.id,
        displayName: "Example West",
        timezone: "Australia/Perth",
      },
    })
  ).id;
  for (const [hrtId, name] of [
    [10, "Workshop"],
    [11, "Stores"],
  ] as const) {
    departments[name] = (
      await db.department.create({
        data: { hrtId, name, level: 1, isActive: true, syncedAt },
      })
    ).id;
  }
  let hrtId = 100;
  for (const first of ["Sam", "Bea", "Fay", "Ann", "Lou", "Kim", "Old"]) {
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
          departmentId: departments.Stores ?? 0,
          locationId: location.id,
          isActive: first !== "Old",
          derivedEmail: `${first.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  }
  const backup = async (first: string, to: string) => {
    await db.person.update({
      where: { id: person(first) },
      data: { backupPersonId: person(to) },
    });
  };
  // Sam is away with Bea as backup; Lou and Kim back each other up; Ann
  // is away with nobody; Old has left.
  await backup("Sam", "Bea");
  await backup("Lou", "Kim");
  await backup("Kim", "Lou");
  await setAway("Sam", true);
  await setAway("Ann", true);
  for (const [department, manager] of [
    ["Workshop", "Ann"],
    ["Stores", "Bea"],
  ] as const) {
    await db.departmentManager.create({
      data: {
        departmentId: departments[department] ?? 0,
        personId: person(manager),
        syncedAt,
      },
    });
  }

  const shared = {
    isActive: true,
    description: "For visitors",
    iconPreset: null,
    defaultVisitMinutes: null,
    thanksHeader: "Thanks",
    thanksBody: "Take a seat.",
    returningVisitors: false,
    deliveryDirections: null,
  };
  const current = await exportSiteSetup(db, siteId);
  const result = await importSiteSetup(
    db,
    siteId,
    {
      ...current,
      buttons: [
        {
          ...shared,
          type: "CHECK_IN",
          internalName: "Visitors",
          label: "Visiting",
          hostScope: "BOTH",
          fields: [
            {
              type: "FULL_NAME",
              title: "Your name",
              placeholder: null,
              required: true,
              isActive: true,
            },
            {
              type: "HOST",
              title: "Who are you seeing?",
              placeholder: null,
              required: true,
              isActive: true,
            },
          ],
          couriers: [],
          recipients: [fallback("fay@example.org")],
        },
        {
          ...shared,
          type: "DELIVERY",
          internalName: "Deliveries",
          label: "Delivery",
          hostScope: null,
          deliveryDirections: "Leave it at the desk.",
          fields: [
            {
              type: "COURIER",
              title: "Who are you with?",
              placeholder: null,
              required: true,
              isActive: true,
            },
          ],
          couriers: [
            { name: "Example Freight", routing: "DISPATCH", isActive: true },
          ],
          recipients: [
            { kind: "PERSON", email: "ann@example.org", role: "RECIPIENT" },
          ],
        },
      ],
    },
    "admin@example.org",
    { apply: true },
  );
  expect(result.saved).toBe(true);
  await publishSite(db, siteId, "admin@example.org");
  buttons = Object.fromEntries(
    (await db.button.findMany()).map((b) => [b.internalName, b.id]),
  );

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

const names = (list: { name: string }[]) => list.map((p) => p.name);

describe("routingWarnings", () => {
  test("finds backup loops, dead ends, and the buttons and departments that reach nobody", async () => {
    const warnings = await routingWarnings(db, NOW);
    expect(warnings.loops.map((loop) => names(loop.people))).toEqual([
      ["Lou Example", "Kim Example"],
    ]);
    // Sam is away but Bea answers; Old has left, so isn't a warning.
    expect(
      warnings.deadEnds.map((d) => [d.person.name, d.reason, d.person.id]),
    ).toEqual([["Ann Example", "away", person("Ann")]]);
    // The delivery's only dispatch person is away, with no fallback group.
    expect(warnings.buttons).toEqual([
      {
        siteId,
        siteName: "Example West",
        buttonId: buttons.Deliveries,
        label: "Delivery",
        problem: "REACHES_NOBODY",
      },
    ]);
    // Workshop's only manager at the site is away; Stores' is there.
    expect(warnings.departments).toEqual([
      {
        siteId,
        siteName: "Example West",
        departmentId: departments.Workshop,
        name: "Workshop",
      },
    ]);
  });

  test("names the site each person in a warning is at, if any", async () => {
    const warnings = await routingWarnings(db, NOW);
    expect(warnings.loops[0]?.people.map((p) => p.siteId)).toEqual([
      siteId,
      siteId,
    ]);
    expect(warnings.deadEnds[0]?.person.siteId).toBe(siteId);

    // Ann moves to a location with no site.
    const elsewhere = await db.location.create({
      data: {
        hrtId: 2,
        name: "Example Yard",
        state: "WA",
        timezone: "Australia/Perth",
        isActive: true,
        syncedAt: new Date("2026-12-01T00:00:00Z"),
      },
    });
    const home = (
      await db.person.findUniqueOrThrow({ where: { id: person("Ann") } })
    ).locationId;
    await db.person.update({
      where: { id: person("Ann") },
      data: { locationId: elsewhere.id },
    });
    try {
      const moved = await routingWarnings(db, NOW);
      expect(
        moved.deadEnds.map((d) => [d.person.name, d.person.siteId]),
      ).toEqual([["Ann Example", null]]);
    } finally {
      await db.person.update({
        where: { id: person("Ann") },
        data: { locationId: home },
      });
      await db.location.delete({ where: { id: elsewhere.id } });
    }
  });

  test("a sign-in button warns when nobody in its fallback group can be told", async () => {
    await setAway("Fay", true);
    try {
      const warnings = await routingWarnings(db, NOW);
      expect(
        warnings.buttons.map((b) => [b.buttonId, b.problem]),
      ).toContainEqual([buttons.Visitors, "FALLBACK_REACHES_NOBODY"]);
    } finally {
      await setAway("Fay", false);
    }
  });

  test("goes quiet once someone down the chain can be told", async () => {
    // A day later in Perth, nobody is away.
    const warnings = await routingWarnings(
      db,
      new Date("2026-12-12T02:00:00Z"),
    );
    expect(warnings.deadEnds).toEqual([]);
    expect(warnings.buttons).toEqual([]);
    expect(warnings.departments).toEqual([]);
    expect(warnings.loops).toHaveLength(1);
  });
});

describe("GET /api/routing-warnings", () => {
  const request = (email: string) =>
    fetch(`${base}/api/routing-warnings`, {
      headers: {
        "X-Proxy-Secret": config.proxySecret,
        "X-User-Email": email,
        "Sec-Fetch-Site": "same-origin",
      },
    });

  test("gives admins the warnings", async () => {
    const response = await request("admin@example.org");
    expect(response.status).toBe(200);
    const warnings = RoutingWarnings.parse(await response.json());
    expect(warnings.loops).toHaveLength(1);
  });

  test("is for admins only", async () => {
    expect((await request("someone@example.org")).status).toBe(403);
    expect((await request("warden@example.org")).status).toBe(403);
  });
});
