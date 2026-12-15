import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  EmailChain,
  PeopleSearchResult,
  SitePeople,
} from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { loadRoutingDirectory, routeWithDirectory } from "../routing.js";
import { seedSettings } from "../settings.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// A site's people and who gets someone's emails now (brief 5, D1), checked
// against routing itself. Every person, place and address is invented.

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
const ADMIN = "admin@example.org";

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let siteId: number;
const people: Record<string, number> = {};
const id = (first: string) => people[first] ?? 0;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = (hrtId: number, name: string, timezone: string) =>
    db.location.create({
      data: { hrtId, name, state: "QLD", timezone, isActive: true, syncedAt },
    });
  const north = await location(1, "Example North", "Australia/Brisbane");
  const south = await location(2, "Example South", "Australia/Perth");
  siteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: north.id,
        displayName: "Example North",
        timezone: "Australia/Brisbane",
      },
    })
  ).id;
  const department = await db.department.create({
    data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
  });

  // Ned's address isn't usable (no @); Old has finished; Zed is at the
  // other location.
  let hrtId = 100;
  for (const first of [
    "Sam",
    "Bea",
    "Dan",
    "Old",
    "Ned",
    "Lou",
    "Max",
    "Zed",
  ]) {
    hrtId += 1;
    people[first] = (
      await db.person.create({
        data: {
          hrtId,
          firstName: first,
          lastName: "Example",
          legalFirstName: first,
          legalLastName: "Example",
          title: first === "Dan" ? "Supervisor" : "Staff",
          departmentId: department.id,
          locationId: first === "Zed" ? south.id : north.id,
          isActive: first !== "Old",
          derivedEmail:
            first === "Ned" ? "ned" : `${first.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  }
  const backup = (from: string, to: string) =>
    db.person.update({
      where: { id: id(from) },
      data: { backupPersonId: id(to) },
    });
  await backup("Sam", "Bea");
  await backup("Bea", "Dan");
  await backup("Old", "Sam");
  await backup("Lou", "Max");
  await backup("Max", "Lou");
  await db.person.update({
    where: { id: id("Dan") },
    data: { emailOverride: "dan.example@example.net" },
  });
  const away = (first: string, firstDay: string, lastDay: string) =>
    db.awayPeriod.create({
      data: {
        personId: id(first),
        firstDay,
        lastDay,
        setVia: "DASHBOARD",
        setBy: ADMIN,
      },
    });
  await away("Bea", "2026-12-10", "2026-12-12"); // today
  await away("Dan", "2026-12-20", "2026-12-21"); // coming
  await away("Sam", "2026-12-01", "2026-12-02"); // ended
  await away("Lou", "2026-12-11", "2026-12-11");
  await away("Max", "2026-12-11", "2026-12-18");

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

const get = (path: string, email = ADMIN) =>
  fetch(`${base}${path}`, {
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
    },
  });

async function chainOf(path: string, email = ADMIN): Promise<EmailChain> {
  const response = await get(path, email);
  expect(response.status).toBe(200);
  return EmailChain.parse(await response.json());
}

// A chain as names and why each was passed by.
const stepsOf = (chain: EmailChain) =>
  chain.steps.map((s) => [s.person.name, s.unavailable, s.awayUntil]);

describe("a site's people", () => {
  test("lists everyone at the site's location, active or not, by name, with what decides their emails", async () => {
    const response = await get(`/api/sites/${String(siteId)}/people`);
    expect(response.status).toBe(200);
    const body = SitePeople.parse(await response.json());
    expect(body.siteId).toBe(siteId);
    expect(body.today).toBe("2026-12-11");
    expect(body.people.map((p) => p.name)).toEqual([
      "Bea Example",
      "Dan Example",
      "Lou Example",
      "Max Example",
      "Ned Example",
      "Old Example",
      "Sam Example",
    ]);
    const who = (name: string) => body.people.find((p) => p.name === name);

    expect(who("Bea Example")).toEqual({
      id: id("Bea"),
      name: "Bea Example",
      departmentName: "Workshop",
      jobTitle: "Staff",
      isActive: true,
      email: "bea@example.org",
      derivedEmail: "bea@example.org",
      emailOverridden: false,
      away: {
        firstDay: "2026-12-10",
        lastDay: "2026-12-12",
        setVia: "DASHBOARD",
        setBy: ADMIN,
      },
      unavailable: "AWAY",
      backupPersonId: id("Dan"),
      backupName: "Dan Example",
    });
    // An override, and an away period still to come: they can be told now.
    expect(who("Dan Example")).toMatchObject({
      jobTitle: "Supervisor",
      email: "dan.example@example.net",
      derivedEmail: "dan@example.org",
      emailOverridden: true,
      away: { firstDay: "2026-12-20", lastDay: "2026-12-21" },
      unavailable: null,
      backupPersonId: null,
      backupName: null,
    });
    // An away period that has ended isn't given.
    expect(who("Sam Example")).toMatchObject({ away: null, unavailable: null });
    expect(who("Old Example")).toMatchObject({
      isActive: false,
      unavailable: "INACTIVE",
    });
    expect(who("Ned Example")).toMatchObject({ unavailable: "NO_EMAIL" });
  });

  test("are for admins, at a site that exists", async () => {
    expect(
      (await get(`/api/sites/${String(siteId)}/people`, "sam@example.org"))
        .status,
    ).toBe(403);
    for (const path of ["/api/sites/999/people", "/api/sites/x/people"]) {
      expect((await get(path)).status).toBe(404);
    }
  });
});

describe("who gets someone's emails now", () => {
  test("someone who can be told gets their own", async () => {
    const chain = await chainOf(`/api/people/${String(id("Sam"))}/chain`);
    expect(chain).toMatchObject({ personId: id("Sam"), end: "TOLD" });
    expect(stepsOf(chain)).toEqual([["Sam Example", null, null]]);
    expect(chain.steps[0]?.person).toEqual({
      id: id("Sam"),
      name: "Sam Example",
      departmentName: "Workshop",
      locationName: "Example North",
      isActive: true,
    });
  });

  test("goes down the chain past anyone who can't be told, saying why", async () => {
    expect(
      stepsOf(await chainOf(`/api/people/${String(id("Bea"))}/chain`)),
    ).toEqual([
      ["Bea Example", "AWAY", "2026-12-12"],
      ["Dan Example", null, null],
    ]);
    // Someone HRT has made inactive has a chain too.
    expect(
      stepsOf(await chainOf(`/api/people/${String(id("Old"))}/chain`)),
    ).toEqual([
      ["Old Example", "INACTIVE", null],
      ["Sam Example", null, null],
    ]);
  });

  test("names a loop, and a chain that runs out", async () => {
    const loop = await chainOf(`/api/people/${String(id("Lou"))}/chain`);
    expect(stepsOf(loop)).toEqual([
      ["Lou Example", "AWAY", "2026-12-11"],
      ["Max Example", "AWAY", "2026-12-18"],
    ]);
    expect(loop).toMatchObject({ end: "LOOP", loopsTo: id("Lou") });

    const out = await chainOf(`/api/people/${String(id("Ned"))}/chain`);
    expect(stepsOf(out)).toEqual([["Ned Example", "NO_EMAIL", null]]);
    expect(out).toMatchObject({ end: "RUNS_OUT", loopsTo: null });
  });

  test("matches who a visit to them would email, and when the fallback group is used", async () => {
    const directory = await loadRoutingDirectory(db, NOW);
    for (const personId of Object.values(people)) {
      const chain = await chainOf(`/api/people/${String(personId)}/chain`);
      const route = routeWithDirectory(
        directory,
        {
          buttonType: "CHECK_IN",
          hostPersonId: personId,
          hostDepartmentId: null,
          courierRouting: null,
        },
        undefined,
        1,
      );
      const told = chain.end === "TOLD" ? chain.steps.at(-1)?.person.id : null;
      expect(route.recipients[0]?.personId ?? null).toBe(told ?? null);
      expect(route.usedFallback).toBe(chain.end !== "TOLD");
    }
  });

  test("anyone's is for admins, and someone nobody has is a 404", async () => {
    expect(
      (await get(`/api/people/${String(id("Bea"))}/chain`, "sam@example.org"))
        .status,
    ).toBe(403);
    expect((await get("/api/people/999/chain")).status).toBe(404);
  });

  test("your own is for anyone in HRT", async () => {
    expect(stepsOf(await chainOf("/api/me/chain", "bea@example.org"))).toEqual([
      ["Bea Example", "AWAY", "2026-12-12"],
      ["Dan Example", null, null],
    ]);
    // Matched by the override, as everywhere else.
    expect(
      (await chainOf("/api/me/chain", "dan.example@example.net")).personId,
    ).toBe(id("Dan"));
    expect((await get("/api/me/chain", "nobody@example.org")).status).toBe(403);
  });
});

describe("people who could be your backup (D117)", () => {
  test("are active people other than you, your own location's first, for anyone in HRT", async () => {
    const response = await get(
      "/api/me/backup-choices?query=example",
      "sam@example.org",
    );
    expect(response.status).toBe(200);
    const body = PeopleSearchResult.parse(await response.json());
    // Old has finished, and Sam is asking; Zed is at the other location.
    expect(body.people.map((p) => p.name)).toEqual([
      "Bea Example",
      "Dan Example",
      "Lou Example",
      "Max Example",
      "Ned Example",
      "Zed Example",
    ]);
    expect(body.people[0]).toEqual({
      id: id("Bea"),
      name: "Bea Example",
      departmentName: "Workshop",
      locationName: "Example North",
      isActive: true,
    });
    expect(body.more).toBe(false);
  });

  test("need search text, and someone in HRT asking", async () => {
    expect(
      (await get("/api/me/backup-choices?query=", "sam@example.org")).status,
    ).toBe(400);
    expect(
      (await get("/api/me/backup-choices?query=sam", "nobody@example.org"))
        .status,
    ).toBe(403);
  });
});
