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
  // The default limit, so a request as large as a site allows fits.
  bodyLimitBytes: 102_400,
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
    path = "/api/sites",
  }: { email?: string; headers?: Record<string, string>; path?: string } = {},
) =>
  fetch(`${base}${path}`, {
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
    // Six months (D64), and no working day end until one is set (D79).
    expect(site).toMatchObject({
      returningVisitorDays: 183,
      workdayEndsAt: null,
    });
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
      // Never published (D59): all of it is unpublished.
      publishedAt: null,
      publishedBy: null,
      hasUnpublishedChanges: true,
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

// A new site at a new location, as an admin makes one.
let nextSite = 0;
async function newSite(): Promise<Site> {
  nextSite += 1;
  const location = await addLocation(`Example Site ${String(nextSite)}`);
  return Site.parse(await (await create(location.id)).json());
}
const siteRequest = (
  id: number | string,
  method = "GET",
  body?: unknown,
  options: { email?: string; headers?: Record<string, string> } = {},
) => request(method, body, { ...options, path: `/api/sites/${String(id)}` });
const patch = (
  id: number,
  body: unknown,
  options?: { email?: string; headers?: Record<string, string> },
) => siteRequest(id, "PATCH", body, options);

const addSignOutButton = (siteId: number, isActive = true) =>
  db.button.create({
    data: {
      siteId,
      type: "SIGN_OUT",
      internalName: "Sign out",
      label: "Sign out",
      position: 0,
      isActive,
      thanksHeader: "Goodbye",
      thanksBody: "Thanks for visiting.",
      returningVisitors: false,
    },
  });

// What a refused change must leave: the site as it was, and no audit event.
async function siteUnchanged(id: number, change: () => Promise<Response>) {
  const before = [
    await db.site.findUnique({ where: { id } }),
    await db.auditEvent.count(),
  ];
  const response = await change();
  expect([
    await db.site.findUnique({ where: { id } }),
    await db.auditEvent.count(),
  ]).toEqual(before);
  return response;
}

describe("GET /api/sites/:id", () => {
  test("gives a site with every setting", async () => {
    const site = await newSite();
    const response = await siteRequest(site.id);
    expect(response.status).toBe(200);
    expect(Site.parse(await response.json())).toEqual(site);
  });

  test.each(["999999", "abc", "0", "-1", "1.5", "2147483648", "99999999999"])(
    "answers 404 for a site id of %s",
    async (id) => {
      const response = await siteRequest(id);
      expect(response.status).toBe(404);
      expect(await errorOf(response)).toMatchObject({
        code: "not_found",
        message: "There's no site with that id.",
      });
    },
  );

  test("refuses a staff member who isn't an admin", async () => {
    const site = await newSite();
    const response = await siteRequest(site.id, "GET", undefined, {
      email: "staff@example.org",
    });
    expect(response.status).toBe(403);
  });
});

describe("PATCH /api/sites/:id", () => {
  test("changes only the fields sent, trimmed, and records one audit event", async () => {
    const site = await newSite();
    const before = await db.auditEvent.count();
    const response = await patch(site.id, {
      displayName: "  Example Front  ",
      timezone: "Australia/Perth",
      endOfDaySignOut: "18:00",
      signOutReminderAt: "16:30",
      workdayEndsAt: "16:00",
      collectionNotice: "We collect your name.\r\nWe keep it 90 days.",
      idleTimeoutSeconds: 120,
      receptionPhone: "08 1234 5678",
    });
    expect(response.status).toBe(200);
    const saved = Site.parse(await response.json());
    expect(saved).toEqual({
      ...site,
      displayName: "Example Front",
      timezone: "Australia/Perth",
      endOfDaySignOut: "18:00",
      signOutReminderAt: "16:30",
      workdayEndsAt: "16:00",
      collectionNotice: "We collect your name.\nWe keep it 90 days.",
      idleTimeoutSeconds: 120,
      receptionPhone: "08 1234 5678",
    });
    expect(Site.parse(await (await siteRequest(site.id)).json())).toEqual(
      saved,
    );

    const events = await db.auditEvent.findMany({ orderBy: { id: "asc" } });
    expect(events).toHaveLength(before + 1);
    expect(events.at(-1)).toMatchObject({
      actor: "admin@example.org",
      action: "site.updated",
      entity: "Site",
      entityId: String(site.id),
      summary:
        'Site "Example Front" changed: displayName, timezone, endOfDaySignOut, signOutReminderAt, workdayEndsAt, collectionNotice, idleTimeoutSeconds, receptionPhone',
    });
  });

  test("clears the reminder, the working day end and the phone with null", async () => {
    const site = await newSite();
    await patch(site.id, {
      signOutReminderAt: "16:30",
      workdayEndsAt: "16:00",
      receptionPhone: "07 1234 5678",
    });
    const saved = Site.parse(
      await (
        await patch(site.id, {
          signOutReminderAt: null,
          workdayEndsAt: null,
          receptionPhone: null,
        })
      ).json(),
    );
    expect(saved).toMatchObject({
      signOutReminderAt: null,
      workdayEndsAt: null,
      receptionPhone: null,
    });
  });

  test("records nothing for a change that changes nothing", async () => {
    const site = await newSite();
    const response = await siteUnchanged(site.id, () =>
      patch(site.id, {
        displayName: site.displayName,
        endOfDaySignOut: site.endOfDaySignOut,
      }),
    );
    expect(response.status).toBe(200);
    expect(
      await siteUnchanged(site.id, () => patch(site.id, {})),
    ).toHaveProperty("status", 200);
  });

  test.each([
    [
      "a time of day of 25:00",
      { endOfDaySignOut: "25:00" },
      "endOfDaySignOut",
      "time_of_day",
    ],
    [
      "a time of day of 9am",
      { signOutReminderAt: "9am" },
      "signOutReminderAt",
      "time_of_day",
    ],
    [
      "a working day end of 25:00",
      { workdayEndsAt: "25:00" },
      "workdayEndsAt",
      "time_of_day",
    ],
    [
      "an unknown time zone",
      { timezone: "Australia/Atlantis" },
      "timezone",
      "time_zone",
    ],
    [
      "a UTC offset for a time zone",
      { timezone: "+10:00" },
      "timezone",
      "time_zone",
    ],
    ["an empty name", { displayName: "   " }, "displayName", "too_short"],
    [
      "a name too long",
      { displayName: "a".repeat(61) },
      "displayName",
      "too_long",
    ],
    [
      "a line break in a one-line text",
      { welcomeText: "Hi\nthere" },
      "welcomeText",
      "line_break",
    ],
    [
      "a control character",
      { startButtonLabel: "Go\u0007" },
      "startButtonLabel",
      "control_character",
    ],
    [
      "an invisible character",
      { buttonScreenText: "Hi\u202E" },
      "buttonScreenText",
      "invisible_character",
    ],
    [
      "a notice too long",
      { collectionNotice: "a".repeat(2001) },
      "collectionNotice",
      "too_long",
    ],
    [
      "an idle time not offered",
      { idleTimeoutSeconds: 45 },
      "idleTimeoutSeconds",
      "not_allowed",
    ],
    [
      "no days for returning visitors",
      { returningVisitorDays: 0 },
      "returningVisitorDays",
      "too_small",
    ],
    [
      "a phone number with letters",
      { receptionPhone: "call reception" },
      "receptionPhone",
      "phone_number",
    ],
    [
      "a layout that doesn't exist",
      { layout: "SIDEWAYS" },
      "layout",
      "not_allowed",
    ],
    [
      "moving the site to another location",
      { locationId: 1 },
      "locationId",
      "unknown_field",
    ],
  ])("refuses %s, naming the field", async (_case, body, path, rule) => {
    const site = await newSite();
    const response = await siteUnchanged(site.id, () => patch(site.id, body));
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details).toEqual([{ path, rule }]);
  });

  test("names every problem at once", async () => {
    const site = await newSite();
    const response = await siteUnchanged(site.id, () =>
      patch(site.id, {
        displayName: "Example Good",
        endOfDaySignOut: "9am",
        timezone: "Nowhere/Place",
      }),
    );
    expect((await errorOf(response)).details).toEqual([
      { path: "timezone", rule: "time_zone" },
      { path: "endOfDaySignOut", rule: "time_of_day" },
    ]);
  });

  describe("keeps a way to sign out (D46)", () => {
    test("refuses hiding the home screen's sign-out with no Sign out button", async () => {
      const site = await newSite();
      const response = await siteUnchanged(site.id, () =>
        patch(site.id, { showSignOutButton: false, welcomeText: "Hello" }),
      );
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toMatchObject({
        message:
          "Visitors need a way to sign out. Add a Sign out button before hiding the one on the home screen.",
        details: [
          { path: "showSignOutButton", rule: "needs_a_way_to_sign_out" },
        ],
      });
    });

    test("refuses it when the Sign out button is inactive", async () => {
      const site = await newSite();
      await addSignOutButton(site.id, false);
      const response = await siteUnchanged(site.id, () =>
        patch(site.id, { showSignOutButton: false }),
      );
      expect(response.status).toBe(400);
    });

    test("allows it while an active Sign out button is there", async () => {
      const site = await newSite();
      await addSignOutButton(site.id);
      const response = await patch(site.id, { showSignOutButton: false });
      expect(response.status).toBe(200);
      expect(Site.parse(await response.json()).showSignOutButton).toBe(false);
    });
  });

  test("answers 404 for a site that doesn't exist, saving nothing", async () => {
    const before = await db.auditEvent.count();
    const response = await patch(999_999, { welcomeText: "Hi" });
    expect(response.status).toBe(404);
    expect(await db.auditEvent.count()).toBe(before);
  });

  test("refuses a staff member who isn't an admin", async () => {
    const site = await newSite();
    const response = await siteUnchanged(site.id, () =>
      patch(site.id, { welcomeText: "Hi" }, { email: "staff@example.org" }),
    );
    expect(response.status).toBe(403);
  });

  test("refuses a change from another site (CSRF)", async () => {
    const site = await newSite();
    const response = await siteUnchanged(site.id, () =>
      patch(
        site.id,
        { welcomeText: "Hi" },
        { headers: { "Sec-Fetch-Site": "cross-site" } },
      ),
    );
    expect(response.status).toBe(403);
  });
});

describe("DELETE /api/sites/:id", () => {
  const remove = (
    id: number,
    options?: { email?: string; headers?: Record<string, string> },
  ) => siteRequest(id, "DELETE", undefined, options);

  test("deletes a site with no buttons, freeing its location", async () => {
    const site = await newSite();
    const before = await db.auditEvent.count();
    const response = await remove(site.id);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect((await siteRequest(site.id)).status).toBe(404);

    const list = SiteList.parse(await (await request("GET")).json());
    expect(list.locationsWithoutSite.map((l) => l.id)).toContain(
      site.location.id,
    );
    expect((await create(site.location.id)).status).toBe(201);

    const events = await db.auditEvent.findMany({ orderBy: { id: "asc" } });
    expect(events).toHaveLength(before + 2);
    expect(events[before]).toMatchObject({
      actor: "admin@example.org",
      action: "site.deleted",
      entity: "Site",
      entityId: String(site.id),
      summary: `Site "${site.displayName}" deleted`,
      details: {
        locationId: site.location.id,
        departmentContacts: 0,
        hiddenDepartments: 0,
        wasPublished: false,
      },
    });
  });

  test("takes its contacts, hidden departments and published setup with it, and nothing else", async () => {
    const site = await newSite();
    const department = await db.department.create({
      data: {
        hrtId: (nextHrtId += 1),
        name: "Workshop",
        level: 0,
        isActive: true,
        syncedAt: new Date("2026-12-01T00:00:00Z"),
      },
    });
    const person = await db.person.create({
      data: {
        hrtId: (nextHrtId += 1),
        firstName: "Sam",
        lastName: "Example",
        legalFirstName: "Sam",
        legalLastName: "Example",
        title: "Technician",
        departmentId: department.id,
        locationId: site.location.id,
        isActive: true,
        derivedEmail: "sam.example@example.org",
        syncedAt: new Date("2026-12-01T00:00:00Z"),
      },
    });
    const other = await newSite();
    for (const siteId of [site.id, other.id]) {
      await db.departmentContact.create({
        data: { siteId, departmentId: department.id, personId: person.id },
      });
      await db.siteHiddenDepartment.create({
        data: { siteId, departmentId: department.id },
      });
    }
    await db.publishedSiteSetup.create({
      data: {
        siteId: site.id,
        setup: {},
        publishedAt: new Date(),
        publishedBy: "admin@example.org",
      },
    });

    expect((await remove(site.id)).status).toBe(204);
    const event = await db.auditEvent.findFirst({ orderBy: { id: "desc" } });
    expect(event?.details).toEqual({
      locationId: site.location.id,
      departmentContacts: 1,
      hiddenDepartments: 1,
      wasPublished: true,
    });
    expect(
      await db.departmentContact.count({ where: { siteId: other.id } }),
    ).toBe(1);
    expect(
      await db.siteHiddenDepartment.count({ where: { siteId: other.id } }),
    ).toBe(1);
    expect(await db.department.count({ where: { id: department.id } })).toBe(1);
    expect(await db.person.count({ where: { id: person.id } })).toBe(1);
  });

  test.each([
    [
      "an active button",
      [true],
      "This site still has 1 button. Delete it first.",
    ],
    [
      "only an inactive button",
      [false],
      "This site still has 1 button. Delete it first.",
    ],
    [
      "two buttons",
      [true, false],
      "This site still has 2 buttons. Delete them first.",
    ],
  ])("refuses a site with %s", async (_case, buttons, message) => {
    const site = await newSite();
    for (const isActive of buttons) await addSignOutButton(site.id, isActive);
    const response = await siteUnchanged(site.id, () => remove(site.id));
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "conflict",
      message,
      details: [{ path: "", rule: "site_has_buttons" }],
    });
  });

  test.each([
    [
      "a paired device",
      [true],
      "This site still has 1 device. Delete it first.",
    ],
    [
      "only an unpaired device",
      [false],
      "This site still has 1 device. Delete it first.",
    ],
    [
      "two devices",
      [true, false],
      "This site still has 2 devices. Delete them first.",
    ],
  ])("refuses a site with %s", async (_case, devices, message) => {
    const site = await newSite();
    for (const [i, paired] of devices.entries()) {
      await db.device.create({
        data: {
          siteId: site.id,
          name: `Front desk ${String(i)}`,
          tokenHash: paired ? `token-${String(site.id)}-${String(i)}` : null,
        },
      });
    }
    const response = await siteUnchanged(site.id, () => remove(site.id));
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "conflict",
      message,
      details: [{ path: "", rule: "site_has_devices" }],
    });
  });

  test.each([
    ["a visit", "visit"],
    ["only a returning visitor", "visitor"],
  ])("refuses a site with %s on record", async (_case, what) => {
    const site = await newSite();
    const at = new Date("2026-12-08T00:30:00Z");
    if (what === "visit") {
      const device = await db.device.create({
        data: { siteId: site.id, name: "Front desk" },
      });
      await db.visit.create({
        data: {
          siteId: site.id,
          buttonName: "Visitor",
          buttonLabel: "Visiting someone",
          buttonType: "NOTIFY",
          visitorName: "Alex Sample",
          status: "SIGNED_OUT",
          signedInAt: at,
          signInDeviceId: device.id,
          signInKey: "key",
          deleteAfter: at,
        },
      });
    } else {
      await db.visitor.create({
        data: {
          siteId: site.id,
          email: "alex@example.com",
          fullName: "Alex Sample",
          firstVisitAt: at,
          lastVisitAt: at,
          deleteAfter: at,
        },
      });
    }
    const response = await siteUnchanged(site.id, () => remove(site.id));
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "conflict",
      message:
        "This site has visits on record. It can be deleted once they've all reached the end of their retention.",
      details: [{ path: "", rule: "site_has_visits" }],
    });
  });

  test("answers 404 for a site that doesn't exist, recording nothing", async () => {
    const before = await db.auditEvent.count();
    expect((await remove(999_999)).status).toBe(404);
    expect(await db.auditEvent.count()).toBe(before);
  });

  test("refuses a staff member who isn't an admin", async () => {
    const site = await newSite();
    const response = await siteUnchanged(site.id, () =>
      remove(site.id, { email: "staff@example.org" }),
    );
    expect(response.status).toBe(403);
  });

  test("refuses a delete from another site (CSRF)", async () => {
    const site = await newSite();
    const response = await siteUnchanged(site.id, () =>
      remove(site.id, { headers: { "Sec-Fetch-Site": "cross-site" } }),
    );
    expect(response.status).toBe(403);
  });
});
