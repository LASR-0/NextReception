import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  DEPARTMENT_CONTACTS_MAX,
  ErrorResponse,
  SiteDepartment,
  SiteDepartmentList,
} from "@nextreception/contract";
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

// A site's departments and their contacts (brief 2, E1) through the whole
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

async function addPerson(
  firstName: string,
  departmentId: number,
  isActive = true,
) {
  const site = await addSite();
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

  test("shows a department's HRT managers as its contacts when it has none of its own", async () => {
    const site = await addSite();
    const department = await addDepartment("Managed");
    const unmanaged = await addDepartment("Unmanaged");
    const pat = await addPerson("Pat", department.id);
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
      contactSource: "HRT_MANAGERS",
      contacts: [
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
    });
    expect(none).toMatchObject({
      contactSource: "HRT_MANAGERS",
      contacts: [],
    });
  });

  test("shows a site's own contacts instead, at that site only", async () => {
    const here = await addSite();
    const there = await addSite();
    const department = await addDepartment("Customised");
    const manager = await addPerson("Manager", department.id);
    const contact = await addPerson("Contact", department.id, false);
    await db.departmentManager.create({
      data: { departmentId: department.id, personId: manager.id, syncedAt },
    });
    await db.departmentContact.create({
      data: {
        siteId: here.id,
        departmentId: department.id,
        personId: contact.id,
      },
    });

    const [atHere] = await departmentsAt(here.id, [department.id]);
    expect(atHere?.contactSource).toBe("CUSTOM");
    expect(atHere?.contacts.map((c) => [c.id, c.isActive])).toEqual([
      [contact.id, false],
    ]);
    const [atThere] = await departmentsAt(there.id, [department.id]);
    expect(atThere?.contactSource).toBe("HRT_MANAGERS");
    expect(atThere?.contacts.map((c) => c.id)).toEqual([manager.id]);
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

const contactsPath = (siteId: number, departmentId: number | string) =>
  `/api/sites/${String(siteId)}/departments/${String(departmentId)}/contacts`;
const setContacts = (
  siteId: number,
  departmentId: number | string,
  body: unknown,
  email?: string,
) => call(contactsPath(siteId, departmentId), email, { method: "PUT", body });
const resetContacts = (
  siteId: number,
  departmentId: number | string,
  email?: string,
) => call(contactsPath(siteId, departmentId), email, { method: "DELETE" });
const errorOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error;
const lastEvent = () => db.auditEvent.findFirst({ orderBy: { id: "desc" } });

// Everything a refused change must leave as it was.
const snapshot = async () => ({
  contacts: await db.departmentContact.findMany({ orderBy: { id: "asc" } }),
  events: await db.auditEvent.count(),
});
async function nothingSaved(change: () => Promise<Response>) {
  const before = await snapshot();
  const response = await change();
  expect(await snapshot()).toEqual(before);
  return response;
}

// Two sites and a department with one HRT manager.
async function managedDepartment(name: string) {
  const here = await addSite();
  const there = await addSite();
  const department = await addDepartment(name);
  const manager = await addPerson("Manager", department.id);
  await db.departmentManager.create({
    data: { departmentId: department.id, personId: manager.id, syncedAt },
  });
  return { here, there, department, manager };
}

describe("PUT /api/sites/:id/departments/:departmentId/contacts", () => {
  test("replaces the managers with the people sent, at that site only, with one audit event", async () => {
    const { here, there, department, manager } =
      await managedDepartment("Setting");
    const ash = await addPerson("Ash", department.id);
    const bea = await addPerson("Bea", department.id);
    const before = await db.auditEvent.count();

    const response = await setContacts(here.id, department.id, {
      personIds: [bea.id, ash.id],
    });
    expect(response.status).toBe(200);
    const saved = SiteDepartment.parse(await response.json());
    expect(saved).toMatchObject({
      id: department.id,
      contactSource: "CUSTOM",
    });
    expect(saved.contacts.map((c) => c.id)).toEqual([ash.id, bea.id]);
    expect(await db.auditEvent.count()).toBe(before + 1);
    expect(await lastEvent()).toMatchObject({
      action: "contacts.saved",
      entity: "Department",
      entityId: String(department.id),
      details: { siteId: here.id, contacts: 2, added: 2, removed: 0 },
    });

    const [atThere] = await departmentsAt(there.id, [department.id]);
    expect(atThere?.contactSource).toBe("HRT_MANAGERS");
    expect(atThere?.contacts.map((c) => c.id)).toEqual([manager.id]);
  });

  test("adds and removes to match the list; the same list again records nothing", async () => {
    const { here, department } = await managedDepartment("Changing");
    const ash = await addPerson("Ash", department.id);
    const bea = await addPerson("Bea", department.id);
    const cal = await addPerson("Cal", department.id);
    await setContacts(here.id, department.id, { personIds: [ash.id, bea.id] });

    const response = await setContacts(here.id, department.id, {
      personIds: [cal.id, bea.id],
    });
    expect(
      SiteDepartment.parse(await response.json()).contacts.map((c) => c.id),
    ).toEqual([bea.id, cal.id]);
    expect(await lastEvent()).toMatchObject({
      details: { contacts: 2, added: 1, removed: 1 },
    });

    const again = await nothingSaved(() =>
      setContacts(here.id, department.id, { personIds: [bea.id, cal.id] }),
    );
    expect(again.status).toBe(200);
  });

  test("keeps someone HRT has made inactive, flagged, but won't add them", async () => {
    const { here, department } = await managedDepartment("Leaving");
    const ash = await addPerson("Ash", department.id);
    const bea = await addPerson("Bea", department.id, false);
    await setContacts(here.id, department.id, { personIds: [ash.id] });
    await db.person.update({
      where: { id: ash.id },
      data: { isActive: false },
    });

    const kept = await setContacts(here.id, department.id, {
      personIds: [ash.id],
    });
    expect(kept.status).toBe(200);
    expect(
      SiteDepartment.parse(await kept.json()).contacts.map((c) => c.isActive),
    ).toEqual([false]);

    const refused = await nothingSaved(() =>
      setContacts(here.id, department.id, { personIds: [ash.id, bea.id] }),
    );
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).details).toEqual([
      { path: "personIds[1]", rule: "person_inactive" },
    ]);
  });

  test.each([
    ["nobody", { personIds: [] }, "personIds", "too_few"],
    [
      "too many",
      {
        personIds: Array.from(
          { length: DEPARTMENT_CONTACTS_MAX + 1 },
          (_, i) => i + 1,
        ),
      },
      "personIds",
      "too_many",
    ],
    ["someone twice", { personIds: [1, 1] }, "personIds[1]", "listed_twice"],
    [
      "no one by that id",
      { personIds: [999_999] },
      "personIds[0]",
      "person_not_found",
    ],
    [
      "a field it doesn't take",
      { personIds: [1], hrt: true },
      "hrt",
      "unknown_field",
    ],
    ["no list", {}, "personIds", "required"],
  ])("refuses %s, with nothing saved", async (_, body, path, rule) => {
    const { here, department } = await managedDepartment("Refusing");
    const response = await nothingSaved(() =>
      setContacts(here.id, department.id, body),
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details?.[0]).toEqual({ path, rule });
  });

  test("answers 404 for a site or department that doesn't exist, or a department that isn't active", async () => {
    const { here, department, manager } = await managedDepartment("Missing");
    const closed = await addDepartment("Closed", { isActive: false });
    const body = { personIds: [manager.id] };
    for (const [siteId, departmentId] of [
      [999_999, department.id],
      [here.id, 999_999],
      [here.id, closed.id],
      [here.id, "abc"],
    ] as const) {
      const response = await nothingSaved(() =>
        setContacts(siteId, departmentId, body),
      );
      expect(response.status).toBe(404);
    }
  });
});

describe("DELETE /api/sites/:id/departments/:departmentId/contacts", () => {
  test("brings back the HRT managers at that site only, with one audit event", async () => {
    const { here, there, department, manager } =
      await managedDepartment("Resetting");
    const ash = await addPerson("Ash", department.id);
    await setContacts(here.id, department.id, { personIds: [ash.id] });
    await setContacts(there.id, department.id, { personIds: [ash.id] });
    const before = await db.auditEvent.count();

    const response = await resetContacts(here.id, department.id);
    expect(response.status).toBe(200);
    const reset = SiteDepartment.parse(await response.json());
    expect(reset.contactSource).toBe("HRT_MANAGERS");
    expect(reset.contacts.map((c) => c.id)).toEqual([manager.id]);
    expect(await db.auditEvent.count()).toBe(before + 1);
    expect(await lastEvent()).toMatchObject({
      action: "contacts.reset",
      entityId: String(department.id),
      details: { siteId: here.id, removed: 1 },
    });

    const [atThere] = await departmentsAt(there.id, [department.id]);
    expect(atThere?.contactSource).toBe("CUSTOM");
  });

  test("changes nothing for a department already on its managers", async () => {
    const { here, department } = await managedDepartment("Unchanged");
    const response = await nothingSaved(() =>
      resetContacts(here.id, department.id),
    );
    expect(response.status).toBe(200);
  });

  test("answers 404 for a department that isn't active", async () => {
    const { here } = await managedDepartment("Gone");
    const closed = await addDepartment("Closed", { isActive: false });
    expect((await resetContacts(here.id, closed.id)).status).toBe(404);
  });
});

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

  test("hides a department at one site, still listed with its contacts, and shows it again, each with an audit event", async () => {
    const { here, there, department, manager } =
      await managedDepartment("Hiding");
    const before = await db.auditEvent.count();

    const hidden = await act(here.id, department.id, "hide");
    expect(hidden.status).toBe(200);
    expect(SiteDepartment.parse(await hidden.json())).toMatchObject({
      hidden: true,
      contactSource: "HRT_MANAGERS",
      contacts: [{ id: manager.id }],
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
    expect(SiteDepartment.parse(await shown.json()).hidden).toBe(false);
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
});

describe("E2's routes are for admins only, from the dashboard", () => {
  test("refuses a staff member who isn't an admin", async () => {
    const { here, department, manager } = await managedDepartment("Staff");
    const body = { personIds: [manager.id] };
    for (const change of [
      () => setContacts(here.id, department.id, body, "staff@example.org"),
      () => resetContacts(here.id, department.id, "staff@example.org"),
    ]) {
      expect((await nothingSaved(change)).status).toBe(403);
    }
  });

  test("refuses a change from another site (CSRF)", async () => {
    const { here, department, manager } = await managedDepartment("Forged");
    const response = await nothingSaved(() =>
      call(contactsPath(here.id, department.id), undefined, {
        method: "PUT",
        body: { personIds: [manager.id] },
        site: "cross-site",
      }),
    );
    expect(response.status).toBe(403);
  });
});
