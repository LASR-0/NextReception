import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SiteDepartment, SiteDepartmentList } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// A site's departments and their HRT managers (brief 2, E1; D84) through the whole
// app, as a browser reaches them through Caddy. Every name here is
// invented. The tests share one database, so each looks only at the
// departments it made.

const config: Config = {
  port: 0,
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

const syncedAt = new Date("2026-12-01T00:00:00Z");
let nextHrtId = 100;
const hrtId = () => (nextHrtId += 1);

let locationCount = 0;
async function addSite() {
  locationCount += 1;
  const location = await db.location.create({
    data: {
      hrtId: hrtId(),
      name: `Example ${String(locationCount)}`,
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  return db.site.create({
    data: {
      locationId: location.id,
      displayName: location.name,
      timezone: "Australia/Brisbane",
      endOfDaySignOut: "23:59",
      welcomeText: "",
      buttonScreenText: "",
      layout: "LOGO_TEXT",
      startButtonLabel: "",
      themeMode: "LIGHT",
      collectionNotice: "",
      returningVisitorDays: 90,
      showSignOutButton: true,
      wakeEnabled: true,
      idleTimeoutSeconds: 30,
    },
  });
}

async function addDepartment(
  name: string,
  { parentId = null as number | null, isActive = true } = {},
) {
  return db.department.create({
    data: { hrtId: hrtId(), name, parentId, level: 0, isActive, syncedAt },
  });
}

// Someone in a department, based at the location given, or else at a site
// of their own.
async function addPerson(
  firstName: string,
  departmentId: number,
  isActive = true,
  locationId?: number,
) {
  const site = locationId === undefined ? await addSite() : { locationId };
  return db.person.create({
    data: {
      hrtId: hrtId(),
      firstName,
      lastName: "Example",
      legalFirstName: firstName,
      legalLastName: "Example",
      title: "Technician",
      departmentId,
      locationId: site.locationId,
      mobile: "0400000000",
      isActive,
      derivedEmail: `${firstName.toLowerCase()}.example@example.org`,
      syncedAt,
    },
  });
}

const call = (
  path: string,
  email = "admin@example.org",
  {
    method = "GET",
    body,
    site = "same-origin",
  }: { method?: string; body?: unknown; site?: string } = {},
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": site,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
async function departmentsAt(siteId: number, ids: readonly number[]) {
  const response = await call(`/api/sites/${String(siteId)}/departments`);
  expect(response.status).toBe(200);
  const { departments } = SiteDepartmentList.parse(await response.json());
  return departments.filter((d) => ids.includes(d.id));
}

describe("GET /api/sites/:id/departments", () => {
  test("lists active departments in tree order, siblings by name", async () => {
    const site = await addSite();
    const top = await addDepartment("Tree Operations");
    const later = await addDepartment("Tree Yards");
    const child = await addDepartment("Valves", { parentId: top.id });
    const earlier = await addDepartment("Pumps", { parentId: top.id });
    const grandchild = await addDepartment("Seals", { parentId: earlier.id });
    const gone = await addDepartment("Tree Closed", { isActive: false });
    const orphan = await addDepartment("Tree Orphan", { parentId: gone.id });
    const ids = [top, later, child, earlier, grandchild, gone, orphan].map(
      (d) => d.id,
    );

    const listed = await departmentsAt(site.id, ids);
    expect(listed.map((d) => [d.name, d.parentId, d.depth])).toEqual([
      ["Tree Operations", null, 0],
      ["Pumps", top.id, 1],
      ["Seals", earlier.id, 2],
      ["Valves", top.id, 1],
      ["Tree Orphan", null, 0],
      ["Tree Yards", null, 0],
    ]);
  });

  test("shows a department's HRT managers, inactive ones flagged, and whether the kiosk shows it (D84)", async () => {
    const site = await addSite();
    const department = await addDepartment("Managed");
    const unmanaged = await addDepartment("Unmanaged");
    const pat = await addPerson("Pat", department.id, true, site.locationId);
    const lee = await addPerson("Lee", department.id, false);
    for (const person of [pat, lee]) {
      await db.departmentManager.create({
        data: { departmentId: department.id, personId: person.id, syncedAt },
      });
    }

    const [managed, none] = await departmentsAt(site.id, [
      department.id,
      unmanaged.id,
    ]);
    expect(managed).toEqual({
      id: department.id,
      name: "Managed",
      parentId: null,
      depth: 0,
      hidden: false,
      managers: [
        {
          id: lee.id,
          name: "Lee Example",
          departmentName: "Managed",
          locationName: expect.any(String) as string,
          isActive: false,
        },
        {
          id: pat.id,
          name: "Pat Example",
          departmentName: "Managed",
          locationName: expect.any(String) as string,
          isActive: true,
        },
      ],
      hasHrtManager: true,
      hasManagerAtSite: true,
      onKiosk: true,
    });
    expect(none).toMatchObject({
      managers: [],
      hasHrtManager: false,
      hasManagerAtSite: false,
      onKiosk: false,
    });
  });

  test("leaves a department off a site's kiosk when its active HRT managers are all based at other sites (D86)", async () => {
    const here = await addSite();
    const there = await addSite();
    const department = await addDepartment("Elsewhere");
    const pat = await addPerson("Pat", department.id, true, there.locationId);
    // Someone HRT has made inactive doesn't count, even based here.
    const lee = await addPerson("Lee", department.id, false, here.locationId);
    for (const person of [pat, lee]) {
      await db.departmentManager.create({
        data: { departmentId: department.id, personId: person.id, syncedAt },
      });
    }
    expect(await departmentsAt(here.id, [department.id])).toMatchObject([
      {
        managers: [
          { id: lee.id, isActive: false },
          { id: pat.id, locationName: there.displayName },
        ],
        hasHrtManager: true,
        hasManagerAtSite: false,
        onKiosk: false,
      },
    ]);
    expect(await departmentsAt(there.id, [department.id])).toMatchObject([
      { hasHrtManager: true, hasManagerAtSite: true, onKiosk: true },
    ]);
  });

  test("leaves a department off the kiosk when its only HRT managers are inactive", async () => {
    const site = await addSite();
    const department = await addDepartment("Left");
    const lee = await addPerson("Lee", department.id, false);
    await db.departmentManager.create({
      data: { departmentId: department.id, personId: lee.id, syncedAt },
    });
    expect(await departmentsAt(site.id, [department.id])).toMatchObject([
      {
        managers: [{ id: lee.id, isActive: false }],
        hasHrtManager: false,
        hasManagerAtSite: false,
        onKiosk: false,
      },
    ]);
  });

  test("lists a department hidden at the site, marked, and shown at another (D48)", async () => {
    const here = await addSite();
    const there = await addSite();
    const department = await addDepartment("Hideaway");
    await db.siteHiddenDepartment.create({
      data: { siteId: here.id, departmentId: department.id },
    });
    expect((await departmentsAt(here.id, [department.id]))[0]?.hidden).toBe(
      true,
    );
    expect((await departmentsAt(there.id, [department.id]))[0]?.hidden).toBe(
      false,
    );
  });

  test("answers 404 for a site that doesn't exist", async () => {
    expect((await call("/api/sites/999999/departments")).status).toBe(404);
    expect((await call("/api/sites/abc/departments")).status).toBe(404);
  });

  test("refuses a staff member who isn't an admin", async () => {
    const site = await addSite();
    const response = await call(
      `/api/sites/${String(site.id)}/departments`,
      "staff@example.org",
    );
    expect(response.status).toBe(403);
  });
});

const lastEvent = () => db.auditEvent.findFirst({ orderBy: { id: "desc" } });

// Two sites and a department with one HRT manager, based at the first.
async function managedDepartment(name: string) {
  const here = await addSite();
  const there = await addSite();
  const department = await addDepartment(name);
  const manager = await addPerson(
    "Manager",
    department.id,
    true,
    here.locationId,
  );
  await db.departmentManager.create({
    data: { departmentId: department.id, personId: manager.id, syncedAt },
  });
  return { here, there, department, manager };
}

describe("POST .../hide and .../show (D48)", () => {
  const act = (
    siteId: number,
    departmentId: number,
    action: string,
    email?: string,
  ) =>
    call(
      `/api/sites/${String(siteId)}/departments/${String(departmentId)}/${action}`,
      email,
      { method: "POST" },
    );

  test("hides a department at one site, still listed with its managers, and shows it again, each with an audit event", async () => {
    const { here, there, department, manager } =
      await managedDepartment("Hiding");
    const before = await db.auditEvent.count();

    const hidden = await act(here.id, department.id, "hide");
    expect(hidden.status).toBe(200);
    expect(SiteDepartment.parse(await hidden.json())).toMatchObject({
      hidden: true,
      managers: [{ id: manager.id }],
      hasHrtManager: true,
      onKiosk: false,
    });
    expect(await lastEvent()).toMatchObject({
      action: "department.hidden",
      entityId: String(department.id),
      details: { siteId: here.id },
    });
    expect((await departmentsAt(here.id, [department.id]))[0]?.hidden).toBe(
      true,
    );
    expect((await departmentsAt(there.id, [department.id]))[0]?.hidden).toBe(
      false,
    );

    const shown = await act(here.id, department.id, "show");
    expect(SiteDepartment.parse(await shown.json())).toMatchObject({
      hidden: false,
      onKiosk: true,
    });
    expect(await lastEvent()).toMatchObject({ action: "department.shown" });
    expect(await db.auditEvent.count()).toBe(before + 2);
  });

  test("changes nothing for a department already so", async () => {
    const { here, department } = await managedDepartment("Already");
    const before = await db.siteHiddenDepartment.count();
    const events = await db.auditEvent.count();
    expect((await act(here.id, department.id, "show")).status).toBe(200);
    await act(here.id, department.id, "hide");
    expect((await act(here.id, department.id, "hide")).status).toBe(200);
    expect(await db.siteHiddenDepartment.count()).toBe(before + 1);
    expect(await db.auditEvent.count()).toBe(events + 1);
  });

  test("answers 404 for a site or department that doesn't exist, or a department that isn't active", async () => {
    const { here, department } = await managedDepartment("Nowhere");
    const closed = await addDepartment("Closed", { isActive: false });
    for (const [siteId, departmentId] of [
      [999_999, department.id],
      [here.id, 999_999],
      [here.id, closed.id],
    ] as const) {
      expect((await act(siteId, departmentId, "hide")).status).toBe(404);
    }
  });

  test("refuses a staff member who isn't an admin", async () => {
    const { here, department } = await managedDepartment("Staff hiding");
    const response = await act(
      here.id,
      department.id,
      "hide",
      "staff@example.org",
    );
    expect(response.status).toBe(403);
    expect((await departmentsAt(here.id, [department.id]))[0]?.hidden).toBe(
      false,
    );
  });

  test("refuses a change from another site (CSRF)", async () => {
    const { here, department } = await managedDepartment("Forged");
    const response = await call(
      `/api/sites/${String(here.id)}/departments/${String(department.id)}/hide`,
      undefined,
      { method: "POST", site: "cross-site" },
    );
    expect(response.status).toBe(403);
    expect((await departmentsAt(here.id, [department.id]))[0]?.hidden).toBe(
      false,
    );
  });

  test("has no contacts to set or reset any more (D84)", async () => {
    const { here, department, manager } = await managedDepartment("Contacts");
    const path = `/api/sites/${String(here.id)}/departments/${String(department.id)}/contacts`;
    expect(
      (
        await call(path, undefined, {
          method: "PUT",
          body: { personIds: [manager.id] },
        })
      ).status,
    ).toBe(404);
    expect((await call(path, undefined, { method: "DELETE" })).status).toBe(
      404,
    );
  });
});
