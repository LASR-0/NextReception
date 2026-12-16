import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Button,
  DevicePairingCode,
  ErrorResponse,
  KioskConfig,
  KioskPairing,
  KioskSignIn,
  KioskSignOut,
  KioskSignedInList,
  type SaveButtonRequest,
} from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { createPairingGuard } from "../pairing-guard.js";
import { RateLimiter } from "../rate-limit.js";
import { seedSettings } from "../settings.js";
import { type VisitEvent, VisitEvents } from "../visit-events.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";
import { kioskRoutes } from "./kiosk.js";

// The kiosk's sign-out screen (brief 3, E5), through the whole app, as an
// iPad reaches it through Caddy. Every site, person and visitor is
// invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 102_400,
  logLevel: "info",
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

// Every line logged, to check no visitor's name reaches one.
const logLines: string[] = [];
const logger = createLogger({
  level: "info",
  write: (line) => logLines.push(line),
});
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

// The sign-outs the live updates heard of (brief 5, B1).
const visitEvents = new VisitEvents();
const heard: VisitEvent[] = [];
visitEvents.subscribe((event) => heard.push(event));

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let alex: number;
let departmentId: number;
const buttons = { meeting: 0, contractor: 0, delivery: 0, south: 0 };
// Two iPads at the north site, one at the south.
const tokens = { front: "", side: "", south: "" };
const kiosks: KioskConfig[] = [];
// The rate limiter's clock: each sign-in moves it on a minute.
let limiterNow = 0;

const viaCaddy = (
  method: string,
  path: string,
  { body, headers = {} }: { body?: unknown; headers?: Record<string, string> },
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const asAdmin = (method: string, path: string, body?: unknown) =>
  viaCaddy(method, path, {
    body,
    headers: {
      "X-User-Email": "admin@example.org",
      "Sec-Fetch-Site": "same-origin",
    },
  });

const kioskHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  "Kiosk-Config-Version": "1",
});

async function pairedDevice(siteId: number, name: string): Promise<string> {
  const added = await asAdmin("POST", "/api/devices", { siteId, name });
  const { pairingCode } = DevicePairingCode.parse(await added.json());
  const paired = await viaCaddy("POST", "/api/kiosk/pair", {
    body: { code: pairingCode },
  });
  return KioskPairing.parse(await paired.json()).token;
}

const question = (
  type: SaveButtonRequest["fields"][number]["type"],
  title: string,
  required = false,
): SaveButtonRequest["fields"][number] => ({
  type,
  title,
  placeholder: null,
  required,
  isActive: true,
});

async function addButton(
  siteId: number,
  button: Partial<SaveButtonRequest> &
    Pick<SaveButtonRequest, "type" | "internalName" | "label" | "fields">,
): Promise<number> {
  const response = await asAdmin(
    "POST",
    `/api/sites/${String(siteId)}/buttons`,
    {
      description: "For visitors",
      iconPreset: null,
      hostScope: null,
      defaultVisitMinutes: null,
      thanksHeader: "Thanks",
      thanksBody: "Take a seat.",
      returningVisitors: false,
      deliveryDirections: null,
      couriers: [],
      recipients: [],
      ...button,
    },
  );
  expect(response.status).toBe(201);
  return Button.parse(await response.json()).id;
}

// The id of a button's question of this type, as the kiosk reads it.
function fieldId(buttonId: number, type: string): number {
  for (const kiosk of kiosks) {
    const button = kiosk.buttons.find((b) => b.id === buttonId);
    if (button === undefined || button.type === "SIGN_OUT") continue;
    const field = button.fields.find((f) => f.type === type);
    if (field !== undefined) return field.id;
  }
  throw new Error(`No ${type} question on button ${String(buttonId)}`);
}

let keys = 0;
async function signedIn(
  buttonId: number,
  name: string,
  more: Record<string, unknown>[] = [],
  token = tokens.front,
): Promise<number> {
  keys += 1;
  limiterNow += 60_000;
  const response = await viaCaddy("POST", "/api/kiosk/sign-in", {
    body: {
      signInKey: `sign-out-key-${String(keys).padStart(6, "0")}`,
      buttonId,
      answers: [
        {
          type: "FULL_NAME",
          fieldId: fieldId(buttonId, "FULL_NAME"),
          value: name,
        },
        ...more,
      ],
    },
    headers: kioskHeaders(token),
  });
  expect(response.status).toBe(201);
  return KioskSignIn.parse(await response.json()).visitId;
}

const host = (pick: Record<string, unknown>) => [
  { type: "HOST", fieldId: fieldId(buttons.meeting, "HOST"), host: pick },
];

async function signedInList(token = tokens.front) {
  const response = await viaCaddy("GET", "/api/kiosk/signed-in", {
    headers: kioskHeaders(token),
  });
  expect(response.status).toBe(200);
  return KioskSignedInList.parse(await response.json()).visitors;
}

const signOut = (visitId: unknown, token = tokens.front) =>
  viaCaddy("POST", "/api/kiosk/sign-out", {
    body: { visitId },
    headers: kioskHeaders(token),
  });

async function signedOut(visitId: number, token = tokens.front) {
  const response = await signOut(visitId, token);
  expect(response.status).toBe(200);
  return KioskSignOut.parse(await response.json());
}

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = (hrtId: number, name: string) =>
    db.location.create({
      data: {
        hrtId,
        name,
        state: "QLD",
        timezone: "Australia/Brisbane",
        isActive: true,
        syncedAt,
      },
    });
  const north = await location(1, "Example North");
  const south = await location(2, "Example South");
  const site = async (locationId: number, displayName: string) =>
    (
      await db.site.create({
        data: {
          ...NEW_SITE_DEFAULTS,
          locationId,
          displayName,
          timezone: "Australia/Brisbane",
        },
      })
    ).id;
  const northSite = await site(north.id, "Example North");
  const southSite = await site(south.id, "Example South");

  departmentId = (
    await db.department.create({
      data: {
        hrtId: 10,
        name: "Customer Service",
        level: 1,
        isActive: true,
        syncedAt,
      },
    })
  ).id;
  const person = async (hrtId: number, firstName: string, lastName: string) =>
    (
      await db.person.create({
        data: {
          hrtId,
          firstName,
          lastName,
          legalFirstName: firstName,
          legalLastName: lastName,
          title: "Engineer",
          departmentId,
          locationId: north.id,
          isActive: true,
          derivedEmail: `${firstName.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  alex = await person(100, "Alex", "Example");
  // The kiosk shows only departments with an HRT manager (D84).
  await db.departmentManager.create({
    data: { departmentId, personId: alex, syncedAt },
  });

  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: noSync,
  });
  const kioskRouter = kioskRoutes({
    branding: { name: "Example Org", logo: null },
    db,
    filesDir: config.filesDir,
    limiter: new RateLimiter(logger, () => limiterNow),
    pairingGuard: createPairingGuard({ logger }),
    visitEvents,
  });
  server = createApp(config, { logger, api, kiosk: kioskRouter }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  const tellAlex = [
    { kind: "PERSON" as const, personId: alex, role: "RECIPIENT" as const },
  ];
  buttons.meeting = await addButton(northSite, {
    type: "CHECK_IN",
    internalName: "Meetings",
    label: "Here for a meeting",
    hostScope: "BOTH",
    fields: [
      question("FULL_NAME", "Your full name", true),
      question("HOST", "Who are you here to see?", true),
    ],
  });
  buttons.contractor = await addButton(northSite, {
    type: "NOTIFY",
    internalName: "Contractors",
    label: "Contractor",
    fields: [question("FULL_NAME", "Your full name", true)],
    recipients: tellAlex,
  });
  buttons.delivery = await addButton(northSite, {
    type: "DELIVERY",
    internalName: "Deliveries",
    label: "Delivery",
    fields: [
      question("FULL_NAME", "Your name", true),
      question("COURIER", "Which courier?", true),
    ],
    couriers: [{ name: "Parcel Co", routing: "DISPATCH", isActive: true }],
    recipients: tellAlex,
  });
  buttons.south = await addButton(southSite, {
    type: "NOTIFY",
    internalName: "South visitors",
    label: "Visiting",
    fields: [question("FULL_NAME", "Your full name", true)],
    recipients: tellAlex,
  });
  for (const siteId of [northSite, southSite]) {
    expect(
      (await asAdmin("POST", `/api/sites/${String(siteId)}/publish`)).status,
    ).toBe(200);
  }

  tokens.front = await pairedDevice(northSite, "Front desk");
  tokens.side = await pairedDevice(northSite, "Side door");
  tokens.south = await pairedDevice(southSite, "South desk");
  for (const token of [tokens.front, tokens.south]) {
    const response = await viaCaddy("GET", "/api/kiosk/config", {
      headers: kioskHeaders(token),
    });
    kiosks.push(KioskConfig.parse(await response.json()));
  }
});
afterAll(async () => {
  server.close();
  await testDb.close();
});

describe("GET /api/kiosk/signed-in", () => {
  test("lists the site's visitors still signed in, earliest first, as the screen shows them", async () => {
    const before = (await signedInList()).length;
    const jordan = await signedIn(buttons.contractor, "Jordan Kay");
    const sam = await signedIn(
      buttons.meeting,
      "Sam Person",
      host({ kind: "PERSON", personId: alex }),
    );
    const morgan = await signedIn(
      buttons.meeting,
      "Alex Morgan",
      host({ kind: "DEPARTMENT", departmentId }),
      tokens.side,
    );
    // Neither a delivery nor another site's visitor.
    await signedIn(buttons.delivery, "Drew Driver", [
      {
        type: "COURIER",
        fieldId: fieldId(buttons.delivery, "COURIER"),
        courierId: kiosks[0]?.buttons.flatMap((b) =>
          b.type === "DELIVERY" ? b.couriers.map((c) => c.id) : [],
        )[0],
      },
    ]);
    await signedIn(buttons.south, "Riley South", [], tokens.south);

    const visits = await db.visit.findMany({
      where: { id: { in: [jordan, sam, morgan] } },
      orderBy: { id: "asc" },
    });
    const at = (id: number) =>
      visits.find((v) => v.id === id)?.signedInAt.toISOString();
    const list = await signedInList();
    expect(list.slice(before)).toEqual([
      {
        visitId: jordan,
        shortName: "Jordan K.",
        hostName: null,
        buttonLabel: "Contractor",
        signedInAt: at(jordan),
      },
      {
        visitId: sam,
        shortName: "Sam P.",
        hostName: "Alex E.",
        buttonLabel: "Here for a meeting",
        signedInAt: at(sam),
      },
      {
        visitId: morgan,
        shortName: "Alex M.",
        hostName: "Customer Service",
        buttonLabel: "Here for a meeting",
        signedInAt: at(morgan),
      },
    ]);
    // Every iPad at the site sees the same list; the other site's its own.
    expect(await signedInList(tokens.side)).toEqual(list);
    expect((await signedInList(tokens.south)).map((v) => v.shortName)).toEqual([
      "Riley S.",
    ]);
  });
});

describe("POST /api/kiosk/sign-out", () => {
  test("signs a visitor out, recording the iPad, from any iPad at the site", async () => {
    const visitId = await signedIn(buttons.contractor, "Casey Leaving");
    const events = await db.auditEvent.count();
    const before = Date.now();
    expect(await signedOut(visitId, tokens.side)).toEqual({
      shortName: "Casey L.",
      alreadySignedOut: false,
    });
    const visit = await db.visit.findUniqueOrThrow({ where: { id: visitId } });
    expect(visit).toMatchObject({
      status: "SIGNED_OUT",
      signOutMethod: "KIOSK",
      signedOutBy: "Side door",
    });
    expect(visit.signedOutAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect((await signedInList()).map((v) => v.visitId)).not.toContain(visitId);
    // No audit event: those record what staff do.
    expect(await db.auditEvent.count()).toBe(events);
  });

  test("twice is harmless: the second time changes nothing and says so", async () => {
    const visitId = await signedIn(buttons.contractor, "Pat Twice");
    await signedOut(visitId);
    const first = await db.visit.findUniqueOrThrow({ where: { id: visitId } });
    const signedOutEvents = () =>
      heard.filter(
        (event) => event.change === "SIGNED_OUT" && event.visitId >= visitId,
      );
    expect(signedOutEvents()).toEqual([
      { visitId, siteId: first.siteId, change: "SIGNED_OUT" },
    ]);
    expect(await signedOut(visitId, tokens.side)).toEqual({
      shortName: "Pat T.",
      alreadySignedOut: true,
    });
    expect(
      await db.visit.findUniqueOrThrow({ where: { id: visitId } }),
    ).toEqual(first);

    // Both at once: one signs out, the other is told it's done.
    const raced = await signedIn(buttons.contractor, "Lee Raced");
    const both = await Promise.all([
      signedOut(raced),
      signedOut(raced, tokens.side),
    ]);
    expect(both.map((a) => a.alreadySignedOut).sort()).toEqual([false, true]);
    // The live updates heard of each sign-out once.
    expect(signedOutEvents().map((event) => event.visitId)).toEqual([
      visitId,
      raced,
    ]);
  });

  test("finds only the site's own visits", async () => {
    const south = await signedIn(buttons.south, "Kim South", [], tokens.south);
    for (const visitId of [south, 999_999]) {
      const response = await signOut(visitId);
      expect(response.status).toBe(404);
    }
    expect(
      (await db.visit.findUniqueOrThrow({ where: { id: south } })).status,
    ).toBe("SIGNED_IN");
    const invalid = await signOut("12");
    expect(invalid.status).toBe(400);
    expect(
      ErrorResponse.parse(await invalid.json()).error.details?.[0]?.path,
    ).toBe("visitId");
  });

  test("refuses a delivery, which was never signed in (D82)", async () => {
    const delivery = await signedIn(buttons.delivery, "Drew Again", [
      {
        type: "COURIER",
        fieldId: fieldId(buttons.delivery, "COURIER"),
        courierId: kiosks[0]?.buttons.flatMap((b) =>
          b.type === "DELIVERY" ? b.couriers.map((c) => c.id) : [],
        )[0],
      },
    ]);
    const before = await db.visit.findUniqueOrThrow({
      where: { id: delivery },
    });
    expect(before.status).toBe("DELIVERED");
    const response = await signOut(delivery);
    expect(response.status).toBe(409);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual([
      { path: "visitId", rule: "delivery_not_signed_in" },
    ]);
    expect(
      await db.visit.findUniqueOrThrow({ where: { id: delivery } }),
    ).toEqual(before);
  });

  test("logs no visitor's name", async () => {
    const visitId = await signedIn(buttons.contractor, "Quinn Quiet");
    logLines.length = 0;
    await signedInList();
    await signedOut(visitId);
    expect(logLines.join("\n")).not.toContain("Quinn");
  });
});
