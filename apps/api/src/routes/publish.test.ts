import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Button,
  ButtonList,
  ErrorResponse,
  KioskConfig,
  type SaveButtonRequest,
  Site,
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

// Publish and discard (brief 2, F5; D59) through the whole app, for sites
// set up through the API. Every name here is invented, and each site has
// people and departments of its own, as the published setup names them.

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
    branding: {
      name: "Example Org",
      logo: {
        bytes: Buffer.from("<svg/>"),
        contentType: "image/svg+xml",
        version: "abc123",
      },
    },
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

const call = (
  method: string,
  path: string,
  body?: unknown,
  { email = "admin@example.org", site = "same-origin" } = {},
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
const json = async <T>(
  schema: { parse: (value: unknown) => T },
  response: Response,
) => schema.parse(await response.json());

type Field = SaveButtonRequest["fields"][number];
const question = (type: Field["type"], extra: Partial<Field> = {}): Field => ({
  type,
  title: `The ${type} question`,
  placeholder: null,
  required: true,
  isActive: true,
  ...extra,
});
const buttonBase = {
  internalName: "Help",
  label: "I need help",
  description: "Not sure who to see",
  iconPreset: "INFO",
  hostScope: null,
  defaultVisitMinutes: null,
  thanksHeader: "Thanks",
  thanksBody: "Someone will be with you soon.",
  returningVisitors: false,
  deliveryDirections: null,
  fields: [question("FULL_NAME")],
  couriers: [],
  recipients: [],
} satisfies Omit<SaveButtonRequest, "type">;

// A site with a sign-in, a delivery and a sign-out button, a person to
// tell, and two departments: one with that person as its HRT manager, one
// hidden.
let sites = 0;
async function setUpSite() {
  sites += 1;
  const n = String(sites);
  const location = await db.location.create({
    data: {
      hrtId: hrtId(),
      name: `Example ${n}`,
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  const site = await db.site.create({
    data: {
      locationId: location.id,
      displayName: `Example ${n}`,
      timezone: "Australia/Brisbane",
      endOfDaySignOut: "23:59",
      welcomeText: "Welcome",
      buttonScreenText: "",
      layout: "LOGO_TEXT",
      startButtonLabel: "Sign in",
      themeMode: "LIGHT",
      collectionNotice: "We collect your name.",
      returningVisitorDays: 90,
      showSignOutButton: true,
      wakeEnabled: true,
      idleTimeoutSeconds: 30,
    },
  });
  const department = (name: string) =>
    db.department.create({
      data: {
        hrtId: hrtId(),
        name: `${name} ${n}`,
        level: 0,
        isActive: true,
        syncedAt,
      },
    });
  const workshop = await department("Workshop");
  const accounts = await department("Accounts");
  const person = await db.person.create({
    data: {
      hrtId: hrtId(),
      firstName: "Sam",
      lastName: "Example",
      legalFirstName: "Sam",
      legalLastName: "Example",
      title: "Technician",
      departmentId: workshop.id,
      locationId: location.id,
      isActive: true,
      derivedEmail: `sam.example@example${n}.org`,
      syncedAt,
    },
  });
  const path = (rest: string) => `/api/sites/${String(site.id)}${rest}`;
  await db.departmentManager.create({
    data: { departmentId: workshop.id, personId: person.id, syncedAt },
  });
  await call("POST", path(`/departments/${String(accounts.id)}/hide`));

  const add = async (body: SaveButtonRequest) =>
    json(Button, await call("POST", path("/buttons"), body));
  const checkIn = await add({
    ...buttonBase,
    type: "CHECK_IN",
    internalName: "Visitor",
    label: "Visiting someone",
    hostScope: "BOTH",
    fields: [question("FULL_NAME"), question("HOST")],
  });
  const delivery = await add({
    ...buttonBase,
    type: "DELIVERY",
    internalName: "Delivery",
    label: "A delivery",
    hostScope: "PEOPLE",
    fields: [question("FULL_NAME"), question("COURIER"), question("HOST")],
    couriers: [
      { name: "Example Freight", routing: "DISPATCH", isActive: true },
      { name: "Example Food", routing: "RECIPIENT", isActive: true },
    ],
    recipients: [{ kind: "PERSON", personId: person.id, role: "RECIPIENT" }],
  });
  await add({
    ...buttonBase,
    type: "SIGN_OUT",
    internalName: "Sign out",
    label: "Sign out",
    description: null,
    fields: [],
  });
  return { site, path, person, workshop, accounts, checkIn, delivery };
}

type Fixture = Awaited<ReturnType<typeof setUpSite>>;
const siteOf = async ({ path }: Fixture) =>
  json(Site, await call("GET", path("")));
const publish = ({ path }: Fixture, options?: object) =>
  call("POST", path("/publish"), undefined, options);
const discard = ({ path }: Fixture, options?: object) =>
  call("POST", path("/discard"), undefined, options);
const preview = async ({ path }: Fixture, source: string) =>
  json(KioskConfig, await call("GET", path(`/kiosk-config?source=${source}`)));
// The setup as the dashboard reads it: the site, its buttons and its
// departments.
const setupOf = async (fixture: Fixture) => {
  return {
    site: await siteOf(fixture),
    buttons: await json(
      ButtonList,
      await call("GET", fixture.path("/buttons")),
    ),
    departments: (
      await json(
        SiteDepartmentList,
        await call("GET", fixture.path("/departments")),
      )
    ).departments.filter((d) =>
      [fixture.workshop.id, fixture.accounts.id].includes(d.id),
    ),
  };
};
const lastEvent = () => db.auditEvent.findFirst({ orderBy: { id: "desc" } });

describe("POST /api/sites/:id/publish", () => {
  test("stores the setup as what the kiosk shows, with one audit event", async () => {
    const fixture = await setUpSite();
    expect(await siteOf(fixture)).toMatchObject({
      publishedAt: null,
      publishedBy: null,
      hasUnpublishedChanges: true,
    });
    const events = await db.auditEvent.count();

    const response = await publish(fixture);
    expect(response.status).toBe(200);
    const published = await json(Site, response);
    expect(published).toMatchObject({
      publishedBy: "admin@example.org",
      hasUnpublishedChanges: false,
    });
    expect(Date.parse(published.publishedAt ?? "")).not.toBeNaN();
    expect(await db.auditEvent.count()).toBe(events + 1);
    expect(await lastEvent()).toMatchObject({
      action: "site.published",
      entityId: String(fixture.site.id),
      details: { buttons: 3, changes: "first publish" },
    });

    // Nothing changed since: nothing to publish.
    const again = await json(Site, await publish(fixture));
    expect(again.publishedAt).toBe(published.publishedAt);
    expect(await db.auditEvent.count()).toBe(events + 1);
  });

  test("a change isn't in the published configuration until it's published", async () => {
    const fixture = await setUpSite();
    await publish(fixture);
    await call("PATCH", fixture.path(""), { welcomeText: "Hello" });
    await call(
      "POST",
      `/api/buttons/${String(fixture.delivery.id)}/deactivate`,
    );

    expect((await siteOf(fixture)).hasUnpublishedChanges).toBe(true);
    const current = await preview(fixture, "current");
    const live = await preview(fixture, "published");
    expect(current.site.welcomeText).toBe("Hello");
    expect(current.buttons.map((b) => b.type)).toEqual([
      "CHECK_IN",
      "SIGN_OUT",
    ]);
    expect(live.site.welcomeText).toBe("Welcome");
    expect(live.buttons.map((b) => b.type)).toEqual([
      "CHECK_IN",
      "DELIVERY",
      "SIGN_OUT",
    ]);
    expect(live.departments.map((d) => d.id)).not.toContain(
      fixture.accounts.id,
    );
    expect(await lastEvent()).toMatchObject({ action: "button.deactivated" });

    await publish(fixture);
    expect(await preview(fixture, "published")).toEqual(current);
    expect(await lastEvent()).toMatchObject({
      action: "site.published",
      details: {
        changes: 'Setting welcomeText changed; Button "A delivery" changed',
      },
    });
  });

  test("reads a setup published with departments' contacts, from before D84, without them", async () => {
    const fixture = await setUpSite();
    const { workshop, accounts, person } = fixture;
    await publish(fixture);
    const row = await db.publishedSiteSetup.findUniqueOrThrow({
      where: { siteId: fixture.site.id },
    });
    await db.publishedSiteSetup.update({
      where: { siteId: fixture.site.id },
      data: {
        setup: {
          ...(row.setup as object),
          departments: [
            { name: accounts.name, hidden: true, contacts: [] },
            {
              name: workshop.name,
              hidden: false,
              contacts: [person.derivedEmail],
            },
          ],
        },
      },
    });

    expect((await siteOf(fixture)).hasUnpublishedChanges).toBe(false);
    const live = await preview(fixture, "published");
    expect(live.departments.map((d) => d.id)).toContain(workshop.id);
    expect(live.departments.map((d) => d.id)).not.toContain(accounts.id);
  });

  test("leaves a department HRT no longer has a manager for off the published kiosk (D84)", async () => {
    const fixture = await setUpSite();
    await publish(fixture);
    expect(
      (await preview(fixture, "published")).departments.map((d) => d.id),
    ).toContain(fixture.workshop.id);

    await db.departmentManager.deleteMany({
      where: { departmentId: fixture.workshop.id },
    });
    expect(
      (await preview(fixture, "published")).departments.map((d) => d.id),
    ).not.toContain(fixture.workshop.id);
  });

  test("leaves a department off the kiosk, published and as it is now, once its HRT managers are all based at another site (D86)", async () => {
    const fixture = await setUpSite();
    await publish(fixture);
    const elsewhere = await db.location.create({
      data: {
        hrtId: hrtId(),
        name: "Example Elsewhere",
        state: "QLD",
        timezone: "Australia/Brisbane",
        isActive: true,
        syncedAt,
      },
    });
    const managers = await db.departmentManager.findMany({
      where: { departmentId: fixture.workshop.id },
    });
    expect(managers.length).toBeGreaterThan(0);
    await db.person.updateMany({
      where: { id: { in: managers.map((m) => m.personId) } },
      data: { locationId: elsewhere.id },
    });
    for (const source of ["published", "current"]) {
      expect(
        (await preview(fixture, source)).departments.map((d) => d.id),
      ).not.toContain(fixture.workshop.id);
    }
  });
});

describe("POST /api/sites/:id/discard", () => {
  test("puts the setup back as published, deleted buttons with their ids, with one audit event", async () => {
    const fixture = await setUpSite();
    const { path, person, accounts, delivery } = fixture;
    await publish(fixture);
    const before = await setupOf(fixture);

    await call("PATCH", path(""), { welcomeText: "Hello" });
    await call("DELETE", `/api/buttons/${String(delivery.id)}`);
    await call("POST", path("/buttons"), {
      ...buttonBase,
      type: "NOTIFY",
      recipients: [{ kind: "PERSON", personId: person.id, role: "RECIPIENT" }],
    });
    await call("POST", path(`/departments/${String(accounts.id)}/show`));
    // HRT makes the delivery's recipient inactive meanwhile: still put back.
    await db.person.update({
      where: { id: person.id },
      data: { isActive: false },
    });
    expect((await siteOf(fixture)).hasUnpublishedChanges).toBe(true);
    const events = await db.auditEvent.count();

    const response = await discard(fixture);
    expect(response.status).toBe(200);
    expect((await json(Site, response)).hasUnpublishedChanges).toBe(false);
    const after = await setupOf(fixture);
    expect(after).toEqual({
      ...before,
      buttons: {
        buttons: before.buttons.buttons.map((b) => ({
          ...b,
          recipients: b.recipients.map((r) =>
            r.kind === "PERSON"
              ? { ...r, person: { ...r.person, isActive: false } }
              : r,
          ),
        })),
      },
      departments: before.departments.map((d) => ({
        ...d,
        managers: d.managers.map((m) => ({ ...m, isActive: false })),
        hasHrtManager: false,
        hasManagerAtSite: false,
        onKiosk: false,
      })),
    });
    expect(await db.auditEvent.count()).toBe(events + 1);
    expect(await lastEvent()).toMatchObject({
      action: "site.discarded",
      entityId: String(fixture.site.id),
    });

    // Nothing changed since: nothing to discard.
    expect((await discard(fixture)).status).toBe(200);
    expect(await db.auditEvent.count()).toBe(events + 1);
  });

  test("refuses a site that has never been published", async () => {
    const fixture = await setUpSite();
    const events = await db.auditEvent.count();
    const response = await discard(fixture);
    expect(response.status).toBe(409);
    expect((await json(ErrorResponse, response)).error.details).toEqual([
      { path: "", rule: "not_published" },
    ]);
    expect(await db.auditEvent.count()).toBe(events);
  });

  test("refuses, saving nothing, what can't be put back", async () => {
    const fixture = await setUpSite();
    await publish(fixture);
    await call("PATCH", fixture.path(""), { welcomeText: "Hello" });
    // The hidden department leaves HRT.
    await db.department.update({
      where: { id: fixture.accounts.id },
      data: { isActive: false },
    });
    const events = await db.auditEvent.count();

    const response = await discard(fixture);
    expect(response.status).toBe(409);
    expect((await json(ErrorResponse, response)).error.details).toEqual([
      { path: "departments[0].name", rule: "department_not_found" },
    ]);
    expect((await siteOf(fixture)).welcomeText).toBe("Hello");
    expect(await db.auditEvent.count()).toBe(events);
  });
});

describe("the published configuration and who can publish", () => {
  test("a site never published has no published configuration", async () => {
    const fixture = await setUpSite();
    const response = await call(
      "GET",
      fixture.path("/kiosk-config?source=published"),
    );
    expect(response.status).toBe(404);
    const other = await call("GET", fixture.path("/kiosk-config?source=draft"));
    expect(other.status).toBe(400);
  });

  test("only admins, from the dashboard, publish or discard", async () => {
    const fixture = await setUpSite();
    for (const options of [
      { email: "staff@example.org" },
      { site: "cross-site" },
    ]) {
      expect((await publish(fixture, options)).status).toBe(403);
      expect((await discard(fixture, options)).status).toBe(403);
    }
    expect((await siteOf(fixture)).publishedAt).toBeNull();
  });
});
