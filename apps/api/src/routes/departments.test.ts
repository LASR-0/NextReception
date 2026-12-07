import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SiteDepartmentList } from "@nextreception/contract";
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

const call = (path: string, email = "admin@example.org") =>
  fetch(`${base}${path}`, {
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
    },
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
