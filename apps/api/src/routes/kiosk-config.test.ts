import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Button,
  ErrorResponse,
  KioskConfig,
  type SaveButtonRequest,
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

// The admin's preview of a site's KioskConfig (brief 2, F1) through the
// whole app, for a site set up through the API. Every name here is
// invented.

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
  email = "admin@example.org",
) =>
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
  internalName: "INTERNAL-ONLY",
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

// A site with one of each button (and an inactive one), a person to tell,
// and four departments: one hidden, one with no HRT manager (D84).
async function setUpSite() {
  const location = await db.location.create({
    data: {
      hrtId: hrtId(),
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  const site = await db.site.create({
    data: {
      locationId: location.id,
      displayName: "Example North",
      timezone: "Australia/Brisbane",
      endOfDaySignOut: "23:59",
      welcomeText: "Welcome",
      buttonScreenText: "What brings you in?",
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
  const departments = [];
  for (const name of ["Workshop", "Accounts", "Purchasing", "Unmanaged"]) {
    departments.push(
      await db.department.create({
        data: { hrtId: hrtId(), name, level: 0, isActive: true, syncedAt },
      }),
    );
  }
  const [workshop, accounts, purchasing] = departments;
  if (
    workshop === undefined ||
    accounts === undefined ||
    purchasing === undefined
  )
    throw new Error();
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
      mobile: "0400000000",
      isActive: true,
      derivedEmail: "sam.example@example.org",
      syncedAt,
    },
  });
  for (const managed of [workshop, accounts, purchasing]) {
    await db.departmentManager.create({
      data: { departmentId: managed.id, personId: person.id, syncedAt },
    });
  }
  await db.siteHiddenDepartment.create({
    data: { siteId: site.id, departmentId: purchasing.id },
  });

  const add = async (body: SaveButtonRequest) => {
    const response = await call(
      "POST",
      `/api/sites/${String(site.id)}/buttons`,
      body,
    );
    expect(response.status).toBe(201);
    return Button.parse(await response.json());
  };
  const checkIn = await add({
    ...buttonBase,
    type: "CHECK_IN",
    hostScope: "BOTH",
    returningVisitors: true,
    fields: [
      question("EMAIL"),
      question("FULL_NAME"),
      question("HOST"),
      question("CHOICE", { options: ["Yes", "No"] }),
    ],
    recipients: [{ kind: "PERSON", personId: person.id, role: "FALLBACK" }],
  });
  const hidden = await add({
    ...buttonBase,
    type: "NOTIFY",
    recipients: [{ kind: "PERSON", personId: person.id, role: "RECIPIENT" }],
  });
  await call("POST", `/api/buttons/${String(hidden.id)}/deactivate`);
  const delivery = await add({
    ...buttonBase,
    type: "DELIVERY",
    fields: [question("FULL_NAME"), question("COURIER")],
    couriers: [
      { name: "Example Freight", routing: "DISPATCH", isActive: true },
    ],
    recipients: [{ kind: "PERSON", personId: person.id, role: "RECIPIENT" }],
    deliveryDirections: "Drive round to the back.",
  });
  const signOut = await add({
    ...buttonBase,
    type: "SIGN_OUT",
    description: null,
    fields: [],
  });
  return { site, ids: [checkIn.id, delivery.id, signOut.id], departments };
}

const preview = (siteId: number, query = "", email?: string) =>
  call(
    "GET",
    `/api/sites/${String(siteId)}/kiosk-config${query}`,
    undefined,
    email,
  );

describe("GET /api/sites/:id/kiosk-config", () => {
  test("gives the site's kiosk configuration, for the newest version", async () => {
    const { site, ids, departments } = await setUpSite();
    const response = await preview(site.id);
    expect(response.status).toBe(200);
    const config = KioskConfig.parse(await response.json());
    expect(config.version).toBe(1);
    expect(config.site).toMatchObject({
      displayName: "Example North",
      logoUrl: "/api/organisation/logo?v=abc123",
      receptionPhone: null,
    });
    expect(config.buttons.map((b) => b.id)).toEqual(ids);
    expect(config.departments.map((d) => d.name)).toEqual([
      "Accounts",
      "Workshop",
    ]);
    for (const left of [departments[2], departments[3]]) {
      expect(config.departments.map((d) => d.id)).not.toContain(left?.id);
    }
  });

  test("has no email address, recipient, internal name or mobile in it", async () => {
    const { site } = await setUpSite();
    const text = await (await preview(site.id)).text();
    expect(text).not.toContain("@");
    expect(text).not.toContain("INTERNAL-ONLY");
    expect(text).not.toContain("Sam");
    expect(text).not.toContain("0400000000");
    expect(text).not.toContain("recipients");
    expect(text).not.toContain("internalName");
  });

  test("takes a version this API builds", async () => {
    const { site } = await setUpSite();
    expect((await preview(site.id, "?version=1")).status).toBe(200);
    for (const [query, rule] of [
      ["?version=0", "too_small"],
      ["?version=2", "too_large"],
      ["?version=one", "wrong_type"],
      ["?build=1", "unknown_field"],
    ] as const) {
      const response = await preview(site.id, query);
      expect(response.status).toBe(400);
      const { error } = ErrorResponse.parse(await response.json());
      expect(error.details?.[0]).toEqual({
        path: query.slice(1).split("=")[0],
        rule,
      });
    }
  });

  test("answers 404 for a site that doesn't exist", async () => {
    expect((await preview(999_999)).status).toBe(404);
  });

  test("refuses a staff member who isn't an admin", async () => {
    const { site } = await setUpSite();
    expect((await preview(site.id, "", "staff@example.org")).status).toBe(403);
  });
});
