import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ErrorResponse, Site, SiteList } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// The site routes (brief 2, C1) through the whole app, as a browser reaches
// them through Caddy. Every location here is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  adminEmails: new Set(["admin@example.org"]),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  dashboardDir: null,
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
  const api = apiRoutes({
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

let nextHrtId = 100;
const addLocation = (
  name: string,
  { isActive = true, state = "QLD", timezone = "Australia/Brisbane" } = {},
) =>
  db.location.create({
    data: {
      hrtId: (nextHrtId += 1),
      name,
      state,
      timezone,
      isActive,
      syncedAt: new Date("2026-12-01T00:00:00Z"),
    },
  });

// A request as Caddy passes it on, from this person's dashboard.
const request = (
  method: string,
  body?: unknown,
  {
    email = "admin@example.org",
    headers = {},
  }: { email?: string; headers?: Record<string, string> } = {},
) =>
  fetch(`${base}/api/sites`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const create = (locationId: unknown, options?: Parameters<typeof request>[2]) =>
  request("POST", { locationId }, options);
const errorOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error;

// What a refused change must leave: no site and no audit event added.
async function nothingSaved(change: () => Promise<Response>) {
  const before = [await db.site.count(), await db.auditEvent.count()];
  const response = await change();
  expect([await db.site.count(), await db.auditEvent.count()]).toEqual(before);
  return response;
}

describe("POST /api/sites", () => {
  test("makes a site from a location: its name, its time zone and the defaults", async () => {
    const location = await addLocation("Example West", {
      state: "WA",
      timezone: "Australia/Perth",
    });
    const response = await create(location.id);
    expect(response.status).toBe(201);
    const site = Site.parse(await response.json());
    expect(site).toEqual({
      ...NEW_SITE_DEFAULTS,
      id: site.id,
      location: {
        id: location.id,
        name: "Example West",
        state: "WA",
        timezone: "Australia/Perth",
        isActive: true,
      },
      displayName: "Example West",
      timezone: "Australia/Perth",
    });
    expect(await db.site.findUnique({ where: { id: site.id } })).toMatchObject({
      locationId: location.id,
      timezone: "Australia/Perth",
    });
  });

  test("records one audit event, naming the admin", async () => {
    const location = await addLocation("Example Audit");
    const before = await db.auditEvent.count();
    const site = Site.parse(await (await create(location.id)).json());
    const events = await db.auditEvent.findMany({ orderBy: { id: "asc" } });
    expect(events).toHaveLength(before + 1);
    expect(events.at(-1)).toMatchObject({
      actor: "admin@example.org",
      action: "site.created",
      entity: "Site",
      entityId: String(site.id),
      summary: 'Site "Example Audit" created',
      details: { locationId: location.id, timezone: "Australia/Brisbane" },
    });
  });

  test("refuses a second site for the same location", async () => {
    const location = await addLocation("Example Twice");
    expect((await create(location.id)).status).toBe(201);
    const response = await nothingSaved(() => create(location.id));
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "conflict",
      message: "That location already has a site.",
      details: [{ path: "locationId", rule: "location_has_site" }],
    });
  });

  test("makes one site when two requests for a location arrive at once", async () => {
    const location = await addLocation("Example Race");
    const statuses = await Promise.all([
      create(location.id),
      create(location.id),
    ]).then((responses) => responses.map((r) => r.status).sort());
    expect(statuses).toEqual([201, 409]);
    expect(await db.site.count({ where: { locationId: location.id } })).toBe(1);
  });

  test("refuses a location the sync left out, which has no row", async () => {
    const response = await nothingSaved(() => create(999_999));
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details).toEqual([
      { path: "locationId", rule: "location_not_found" },
    ]);
  });

  test("refuses a location HRT no longer lists", async () => {
    const location = await addLocation("Example Closed", { isActive: false });
    const response = await nothingSaved(() => create(location.id));
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details).toEqual([
      { path: "locationId", rule: "location_inactive" },
    ]);
  });

  test.each([
    ["a location id that isn't a number", { locationId: "1" }, "wrong_type"],
    ["no location id", {}, "required"],
    [
      "a field it doesn't take",
      { locationId: 1, displayName: "Mine" },
      "unknown_field",
    ],
  ])("refuses %s", async (_case, body, rule) => {
    const response = await nothingSaved(() => request("POST", body));
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details?.map((d) => d.rule)).toContain(
      rule,
    );
  });

  test("refuses a staff member who isn't an admin", async () => {
    const location = await addLocation("Example Staff");
    const response = await nothingSaved(() =>
      create(location.id, { email: "staff@example.org" }),
    );
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe("forbidden");
  });

  test("refuses a request from another site (CSRF)", async () => {
    const location = await addLocation("Example Cross");
    const response = await nothingSaved(() =>
      create(location.id, { headers: { "Sec-Fetch-Site": "cross-site" } }),
    );
    expect(response.status).toBe(403);
  });
});

describe("GET /api/sites", () => {
  test("lists the sites, and only the active locations with none, by name", async () => {
    const withSite = await addLocation("Example Lister B");
    await create(withSite.id);
    const free = await addLocation("Example Lister A");
    const closed = await addLocation("Example Lister C", { isActive: false });

    const response = await request("GET");
    expect(response.status).toBe(200);
    const list = SiteList.parse(await response.json());

    const siteNames = list.sites.map((s) => s.displayName);
    expect(siteNames).toContain("Example Lister B");
    expect(siteNames).toEqual([...siteNames].sort());

    const freeIds = list.locationsWithoutSite.map((l) => l.id);
    expect(freeIds).toContain(free.id);
    expect(freeIds).not.toContain(withSite.id);
    expect(freeIds).not.toContain(closed.id);
    const freeNames = list.locationsWithoutSite.map((l) => l.name);
    expect(freeNames).toEqual([...freeNames].sort());
  });

  test("refuses a staff member who isn't an admin", async () => {
    const response = await request("GET", undefined, {
      email: "staff@example.org",
    });
    expect(response.status).toBe(403);
  });
});
