import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Me } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { seedSettings } from "../settings.js";
import { publishSite } from "../publish.js";
import { createSite } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// GET /api/me for the dashboard's frame (brief 5, A3): roles, the person
// in HRT, their location's site and every site to pick from. Every person
// and place is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: "x-user-name",
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(["sam@example.org"]),
  superUserEmails: new Set(["kim@example.org"]),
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

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
const people: Record<string, number> = {};
const sites: Record<string, number> = {};

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = (hrtId: number, name: string, timezone: string) =>
    db.location.create({
      data: {
        hrtId,
        name,
        state: "QLD",
        timezone,
        isActive: true,
        syncedAt,
      },
    });
  // South is set up before North, so the list's order is by name, not id.
  const south = await location(1, "Example South", "Australia/Sydney");
  const north = await location(2, "Example North", "Australia/Brisbane");
  const west = await location(3, "Example West", "Australia/Perth");
  sites.South = (await createSite(db, south.id, "admin@example.org")).id;
  sites.North = (await createSite(db, north.id, "admin@example.org")).id;

  const department = await db.department.create({
    data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
  });
  const person = async (
    first: string,
    locationId: number,
    extra: { isActive?: boolean; emailOverride?: string } = {},
  ) => {
    people[first] = (
      await db.person.create({
        data: {
          hrtId: 100 + Object.keys(people).length,
          firstName: first,
          lastName: "Example",
          legalFirstName: first,
          legalLastName: "Example",
          title: "Staff",
          departmentId: department.id,
          locationId,
          isActive: extra.isActive ?? true,
          derivedEmail: `${first.toLowerCase()}@example.org`,
          emailOverride: extra.emailOverride ?? null,
          syncedAt,
        },
      })
    ).id;
  };
  await person("Sam", north.id);
  await person("Kim", south.id);
  await person("Wes", west.id);
  await person("Ola", north.id, { isActive: false });
  await person("Cam", south.id, {
    emailOverride: "cam.contractor@example.net",
  });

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

async function me(email: string, name?: string): Promise<Me> {
  const response = await fetch(`${base}/api/me`, {
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      ...(name === undefined ? {} : { "X-User-Name": name }),
    },
  });
  expect(response.status).toBe(200);
  return Me.parse(await response.json());
}

const everySite = () => [
  {
    id: sites.North,
    displayName: "Example North",
    timezone: "Australia/Brisbane",
  },
  {
    id: sites.South,
    displayName: "Example South",
    timezone: "Australia/Sydney",
  },
];

describe("GET /api/me", () => {
  test("gives a person in HRT, their location's site and every site by name", async () => {
    expect(await me("Sam@Example.org", "Sam Example")).toEqual({
      email: "sam@example.org",
      name: "Sam Example",
      isAdmin: false,
      hasSiteRole: true,
      personId: people.Sam,
      siteId: sites.North,
      sites: everySite(),
    });
  });

  test("counts a super user as having a site role, as a warden is", async () => {
    const kim = await me("kim@example.org");
    expect(kim.hasSiteRole).toBe(true);
    expect(kim.siteId).toBe(sites.South);
  });

  test("matches a person by their email override, not HRT's rule", async () => {
    const cam = await me("cam.contractor@example.net");
    expect(cam.personId).toBe(people.Cam);
    expect(cam.siteId).toBe(sites.South);
    expect((await me("cam@example.org")).personId).toBeNull();
  });

  test("gives no site when the person's location has none", async () => {
    const wes = await me("wes@example.org");
    expect(wes.personId).toBe(people.Wes);
    expect(wes.siteId).toBeNull();
    expect(wes.hasSiteRole).toBe(false);
    expect(wes.sites).toEqual(everySite());
  });

  test("gives no person or site for someone HRT doesn't know, or no longer has", async () => {
    for (const email of ["admin@example.org", "ola@example.org"]) {
      const someone = await me(email);
      expect(someone.personId).toBeNull();
      expect(someone.siteId).toBeNull();
      expect(someone.sites).toEqual(everySite());
    }
    const admin = await me("admin@example.org");
    expect(admin.isAdmin).toBe(true);
    expect(admin.hasSiteRole).toBe(false);
  });

  test("gives a published site's zone as published, not one saved since", async () => {
    const north = sites.North;
    if (north === undefined) throw new Error("North wasn't set up");
    await publishSite(db, north, "admin@example.org");
    await db.site.update({
      where: { id: sites.North },
      data: { timezone: "Australia/Perth" },
    });
    try {
      // Its day still runs by Brisbane until the new zone is published.
      expect((await me("sam@example.org")).sites).toEqual(everySite());
      await publishSite(db, north, "admin@example.org");
      expect((await me("sam@example.org")).sites[0]).toEqual({
        id: sites.North,
        displayName: "Example North",
        timezone: "Australia/Perth",
      });
    } finally {
      await db.site.update({
        where: { id: sites.North },
        data: { timezone: "Australia/Brisbane" },
      });
      await db.publishedSiteSetup.delete({ where: { siteId: sites.North } });
    }
  });
});
