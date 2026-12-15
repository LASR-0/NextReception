import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Button,
  DevicePairingCode,
  ErrorResponse,
  KioskConfig,
  KioskPairing,
  KioskReturningVisitor,
  KioskSignIn,
  KioskVisitorLookup,
  type SaveButtonRequest,
} from "@nextreception/contract";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { createPairingGuard } from "../pairing-guard.js";
import { KIOSK_LIMITS, RateLimiter } from "../rate-limit.js";
import { seedSettings } from "../settings.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";
import { kioskRoutes } from "./kiosk.js";

// Returning visitors (brief 3, E4; D64, D65), through the whole app, as an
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
  filesDir: mkdtempSync(join(tmpdir(), "nextreception-returning-")),
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};

const DAY_MS = 86_400_000;

// Every line logged, to check nothing a visitor typed reaches one.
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

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let siteId: number;
let otherSiteId: number;
let alex: number;
let jo: number;
// Buttons that remember visitors (one asking for a host), one that
// doesn't, and the other site's.
const buttons = { returning: 0, checkIn: 0, plain: 0, other: 0 };
let departmentId: number;
let token: string;
let otherToken: string;
const kiosks = new Map<string, KioskConfig>();
// The rate limiter's clock: each request moves it on a minute, so the
// tests stay within D72's limits.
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

const kioskHeaders = (deviceToken: string) => ({
  Authorization: `Bearer ${deviceToken}`,
  "Kiosk-Config-Version": "1",
});

async function pairedDevice(atSite: number, name: string): Promise<string> {
  const added = await asAdmin("POST", "/api/devices", {
    siteId: atSite,
    name,
  });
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
  atSite: number,
  button: Pick<
    SaveButtonRequest,
    "internalName" | "label" | "returningVisitors" | "fields"
  > &
    Partial<Pick<SaveButtonRequest, "type" | "hostScope">>,
  recipient: number,
): Promise<number> {
  const response = await asAdmin(
    "POST",
    `/api/sites/${String(atSite)}/buttons`,
    {
      type: "NOTIFY",
      description: "For visitors",
      iconPreset: null,
      hostScope: null,
      defaultVisitMinutes: null,
      thanksHeader: "Thanks",
      thanksBody: "Take a seat.",
      deliveryDirections: null,
      couriers: [],
      // A check-in button tells its fallback group only.
      recipients: [
        {
          kind: "PERSON",
          personId: recipient,
          role: button.type === "CHECK_IN" ? "FALLBACK" : "RECIPIENT",
        },
      ],
      ...button,
    },
  );
  expect(response.status).toBe(201);
  return Button.parse(await response.json()).id;
}

const publish = async (atSite: number) => {
  expect(
    (await asAdmin("POST", `/api/sites/${String(atSite)}/publish`)).status,
  ).toBe(200);
};

async function readConfig(deviceToken: string): Promise<KioskConfig> {
  const response = await viaCaddy("GET", "/api/kiosk/config", {
    headers: kioskHeaders(deviceToken),
  });
  expect(response.status).toBe(200);
  return KioskConfig.parse(await response.json());
}

// The id of a button's question of this type, as the kiosk reads it.
function fieldId(buttonId: number, type: string): number {
  for (const kiosk of kiosks.values()) {
    const button = kiosk.buttons.find((b) => b.id === buttonId);
    if (button === undefined || button.type === "SIGN_OUT") continue;
    const field = button.fields.find((f) => f.type === type);
    if (field !== undefined) return field.id;
  }
  throw new Error(`No ${type} question on button ${String(buttonId)}`);
}

let keys = 0;
const newKey = () => {
  keys += 1;
  return `returning-key-${String(keys).padStart(6, "0")}`;
};

// A small photo, as the kiosk would send it.
let photo: string;

// A visitor's answers to a button, leaving out any given as undefined.
function answers(
  buttonId: number,
  given: {
    email?: string;
    name?: string;
    company?: string;
    phone?: string;
    // A photo just taken, in base64, or "KEPT" for the one from last time.
    photo?: string;
    host?:
      | { kind: "PERSON"; personId: number }
      | {
          kind: "DEPARTMENT";
          departmentId: number;
        };
  },
) {
  const all = [
    given.email === undefined
      ? null
      : {
          type: "EMAIL",
          fieldId: fieldId(buttonId, "EMAIL"),
          value: given.email,
        },
    {
      type: "FULL_NAME",
      fieldId: fieldId(buttonId, "FULL_NAME"),
      value: given.name ?? "Sam Visitor",
    },
    given.company === undefined
      ? null
      : {
          type: "COMPANY",
          fieldId: fieldId(buttonId, "COMPANY"),
          value: given.company,
        },
    given.phone === undefined
      ? null
      : {
          type: "PHONE",
          fieldId: fieldId(buttonId, "PHONE"),
          value: given.phone,
        },
    given.photo === undefined
      ? null
      : {
          type: "PHOTO",
          fieldId: fieldId(buttonId, "PHOTO"),
          photo:
            given.photo === "KEPT"
              ? { kind: "KEPT" }
              : { kind: "TAKEN", jpeg: given.photo },
        },
    given.host === undefined
      ? null
      : { type: "HOST", fieldId: fieldId(buttonId, "HOST"), host: given.host },
  ];
  return all.filter((answer) => answer !== null);
}

async function signedIn(
  buttonId: number,
  given: Parameters<typeof answers>[1],
  deviceToken = token,
) {
  limiterNow += 60_000;
  const response = await viaCaddy("POST", "/api/kiosk/sign-in", {
    body: { signInKey: newKey(), buttonId, answers: answers(buttonId, given) },
    headers: kioskHeaders(deviceToken),
  });
  expect(response.status).toBe(201);
  const { visitId } = KioskSignIn.parse(await response.json());
  return db.visit.findUniqueOrThrow({ where: { id: visitId } });
}

const visitorAt = (atSite: number, email: string) =>
  db.visitor.findUnique({ where: { siteId_email: { siteId: atSite, email } } });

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
  siteId = await site(north.id, "Example North");
  otherSiteId = await site(south.id, "Example South");

  departmentId = (
    await db.department.create({
      data: {
        hrtId: 10,
        name: "Engineering",
        level: 1,
        isActive: true,
        syncedAt,
      },
    })
  ).id;
  const person = async (
    hrtId: number,
    firstName: string,
    lastName: string,
    locationId: number,
  ) =>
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
          locationId,
          isActive: true,
          derivedEmail: `${firstName.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  alex = await person(100, "Alex", "Example", north.id);
  jo = await person(101, "Jo", "Sample", south.id);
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
  });
  server = createApp(config, { logger, api, kiosk: kioskRouter }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  const remembering = [
    question("EMAIL", "Your email"),
    question("FULL_NAME", "Your full name", true),
    question("COMPANY", "Your company"),
    question("PHONE", "Your mobile"),
    question("PHOTO", "Your photo"),
  ];
  buttons.returning = await addButton(
    siteId,
    {
      internalName: "Regular visitors",
      label: "Visiting",
      returningVisitors: true,
      fields: remembering,
    },
    alex,
  );
  buttons.checkIn = await addButton(
    siteId,
    {
      type: "CHECK_IN",
      hostScope: "BOTH",
      internalName: "Meetings",
      label: "Here for a meeting",
      returningVisitors: true,
      fields: [
        question("EMAIL", "Your email"),
        question("FULL_NAME", "Your full name", true),
        question("PHONE", "Your mobile"),
        question("HOST", "Who are you here to see?", true),
      ],
    },
    alex,
  );
  buttons.plain = await addButton(
    siteId,
    {
      internalName: "One-off visitors",
      label: "First time here",
      returningVisitors: false,
      fields: [
        question("FULL_NAME", "Your full name", true),
        question("EMAIL", "Your email"),
        question("PHOTO", "Your photo"),
      ],
    },
    alex,
  );
  buttons.other = await addButton(
    otherSiteId,
    {
      internalName: "South visitors",
      label: "Visiting",
      returningVisitors: true,
      fields: remembering,
    },
    jo,
  );
  await publish(siteId);
  await publish(otherSiteId);

  token = await pairedDevice(siteId, "Front desk");
  otherToken = await pairedDevice(otherSiteId, "South desk");
  kiosks.set("north", await readConfig(token));
  kiosks.set("south", await readConfig(otherToken));

  photo = (
    await sharp({
      create: { width: 40, height: 30, channels: 3, background: "#4080c0" },
    })
      .jpeg()
      .toBuffer()
  ).toString("base64");
});
afterAll(async () => {
  server.close();
  await testDb.close();
  rmSync(config.filesDir, { recursive: true, force: true });
});

describe("the returning-visitor record at sign-in (D64)", () => {
  test("is made from the first sign-in, with the email lowercased, and the visit links to it", async () => {
    const visit = await signedIn(buttons.returning, {
      email: " First.Visitor@Example.com ",
      name: "Robin First",
      company: "Example Pty Ltd",
      phone: "0400 000 111",
      photo,
    });
    const visitor = await visitorAt(siteId, "first.visitor@example.com");
    expect(visitor).toMatchObject({
      fullName: "Robin First",
      company: "Example Pty Ltd",
      phone: "0400 000 111",
      lastPhotoFileId: visit.photoFileId,
      firstVisitAt: visit.signedInAt,
      lastVisitAt: visit.signedInAt,
    });
    expect(visit.photoFileId).not.toBeNull();
    expect(visit.visitorId).toBe(visitor?.id);
    // The site's returningVisitorDays, 183 for a new site.
    expect(visitor?.deleteAfter.getTime()).toBe(
      visit.signedInAt.getTime() + 183 * DAY_MS,
    );
  });

  test("takes each later visit's answers, keeping the photo when none is taken", async () => {
    const first = await signedIn(buttons.returning, {
      email: "again@example.com",
      name: "Casey Again",
      company: "Old Company",
      phone: "0400 000 222",
      photo,
    });
    const second = await signedIn(buttons.returning, {
      email: "Again@Example.com",
      name: "Casey Again-Later",
      phone: "0400 000 333",
    });
    const visitor = await visitorAt(siteId, "again@example.com");
    expect(visitor).toMatchObject({
      id: first.visitorId,
      fullName: "Casey Again-Later",
      // Left unanswered this time.
      company: null,
      phone: "0400 000 333",
      lastPhotoFileId: first.photoFileId,
      // When the photo was taken, not the visit after (D83).
      lastPhotoTakenAt: first.signedInAt,
      firstVisitAt: first.signedInAt,
      lastVisitAt: second.signedInAt,
    });
    expect(second.visitorId).toBe(first.visitorId);
    expect(visitor?.deleteAfter.getTime()).toBe(
      second.signedInAt.getTime() + 183 * DAY_MS,
    );

    // A new photo replaces it.
    const third = await signedIn(buttons.returning, {
      email: "again@example.com",
      photo,
    });
    expect(third.photoFileId).not.toBe(first.photoFileId);
    expect(await visitorAt(siteId, "again@example.com")).toMatchObject({
      lastPhotoFileId: third.photoFileId,
      lastPhotoTakenAt: third.signedInAt,
    });

    // "Use this photo" takes none: it was taken at the third visit.
    await signedIn(buttons.returning, {
      email: "again@example.com",
      photo: "KEPT",
    });
    expect(
      (await visitorAt(siteId, "again@example.com"))?.lastPhotoTakenAt,
    ).toEqual(third.signedInAt);
  });

  test("starts again, without the photo, once the record is past its time", async () => {
    const first = await signedIn(buttons.returning, {
      email: "lapsed@example.com",
      company: "Lapsed Co",
      photo,
    });
    // Past its deleteAfter, but not yet deleted (brief 7's job).
    await db.visitor.update({
      where: { id: first.visitorId ?? 0 },
      data: { deleteAfter: new Date(Date.now() - 1000) },
    });
    const again = await signedIn(buttons.returning, {
      email: "lapsed@example.com",
    });
    expect(await visitorAt(siteId, "lapsed@example.com")).toMatchObject({
      company: null,
      lastPhotoFileId: null,
      lastPhotoTakenAt: null,
      firstVisitAt: again.signedInAt,
      lastVisitAt: again.signedInAt,
    });
  });

  test("isn't made without an email, or by a button that doesn't remember visitors", async () => {
    const before = await db.visitor.count();
    const noEmail = await signedIn(buttons.returning, { name: "No Email" });
    expect(noEmail.visitorId).toBeNull();
    const plain = await signedIn(buttons.plain, {
      email: "plain@example.com",
    });
    expect(plain.visitorId).toBeNull();
    expect(await db.visitor.count()).toBe(before);
  });

  test("is kept per site", async () => {
    const north = await signedIn(buttons.returning, {
      email: "both@example.com",
      name: "Both North",
    });
    const south = await signedIn(
      buttons.other,
      { email: "both@example.com", name: "Both South" },
      otherToken,
    );
    expect(north.visitorId).not.toBe(south.visitorId);
    expect((await visitorAt(siteId, "both@example.com"))?.fullName).toBe(
      "Both North",
    );
    expect((await visitorAt(otherSiteId, "both@example.com"))?.fullName).toBe(
      "Both South",
    );
  });

  test("is remembered as long as the published setup says", async () => {
    expect(
      (
        await asAdmin("PATCH", `/api/sites/${String(siteId)}`, {
          returningVisitorDays: 30,
        })
      ).status,
    ).toBe(200);
    const draft = await signedIn(buttons.returning, {
      email: "days@example.com",
    });
    expect(
      (await visitorAt(siteId, "days@example.com"))?.deleteAfter.getTime(),
    ).toBe(draft.signedInAt.getTime() + 183 * DAY_MS);

    await publish(siteId);
    const published = await signedIn(buttons.returning, {
      email: "days@example.com",
    });
    expect(
      (await visitorAt(siteId, "days@example.com"))?.deleteAfter.getTime(),
    ).toBe(published.signedInAt.getTime() + 30 * DAY_MS);
  });
});

// The lookup and the confirmation, from this site's iPad unless another
// token is given. Each moves the limiter's clock on a minute unless held.
const ask = (
  step: "lookup" | "confirm",
  body: Record<string, unknown>,
  { deviceToken = token, holdClock = false } = {},
) => {
  if (!holdClock) limiterNow += 60_000;
  return viaCaddy("POST", `/api/kiosk/visitors/${step}`, {
    body,
    headers: kioskHeaders(deviceToken),
  });
};
async function lookedUp(email: string, buttonId = buttons.returning) {
  const response = await ask("lookup", { buttonId, email });
  expect(response.status).toBe(200);
  return KioskVisitorLookup.parse(await response.json()).visitor;
}
async function confirmed(email: string, buttonId = buttons.returning) {
  const response = await ask("confirm", { buttonId, email });
  expect(response.status).toBe(200);
  return KioskReturningVisitor.parse(await response.json()).visitor;
}

describe("POST /api/kiosk/visitors/lookup (D65)", () => {
  test("shows only the shortened name, the phone's last digits, the last visit and its host", async () => {
    await signedIn(buttons.checkIn, {
      email: "lookup@example.com",
      name: "Sam Lookup Person",
      phone: "+61 400 123 482",
      host: { kind: "DEPARTMENT", departmentId },
    });
    const last = await signedIn(buttons.checkIn, {
      email: "lookup@example.com",
      name: "Sam Lookup Person",
      phone: "+61 400 123 482",
      host: { kind: "PERSON", personId: alex },
    });
    const response = await ask("lookup", {
      buttonId: buttons.checkIn,
      email: "  LOOKUP@example.com",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    // Exactly these, and nothing else.
    expect(await response.json()).toEqual({
      visitor: {
        shortName: "Sam P.",
        phoneEnding: "482",
        lastVisitAt: last.signedInAt.toISOString(),
        lastHostName: "Alex E.",
      },
    });
  });

  test("names a department in full, and no host for a button that tells its own people", async () => {
    await signedIn(buttons.checkIn, {
      email: "department@example.com",
      host: { kind: "DEPARTMENT", departmentId },
    });
    expect(await lookedUp("department@example.com")).toMatchObject({
      lastHostName: "Engineering",
      phoneEnding: null,
    });
    await signedIn(buttons.returning, { email: "department@example.com" });
    expect((await lookedUp("department@example.com"))?.lastHostName).toBeNull();
  });

  test("finds nobody for an email the site doesn't know, another site's visitor, or one no longer remembered", async () => {
    expect(await lookedUp("nobody@example.com")).toBeNull();
    await signedIn(
      buttons.other,
      { email: "south-only@example.com" },
      otherToken,
    );
    expect(await lookedUp("south-only@example.com")).toBeNull();
    expect(await confirmed("south-only@example.com")).toBeNull();

    const visit = await signedIn(buttons.returning, {
      email: "forgotten@example.com",
    });
    await db.visitor.update({
      where: { id: visit.visitorId ?? 0 },
      data: { deleteAfter: new Date(Date.now() - 1000) },
    });
    expect(await lookedUp("forgotten@example.com")).toBeNull();
    expect(await confirmed("forgotten@example.com")).toBeNull();
  });

  test("is refused for a button that doesn't remember visitors, or isn't on the kiosk", async () => {
    for (const [buttonId, rule] of [
      [buttons.plain, "returning_visitors_off"],
      [buttons.other, "button_not_found"],
      [999_999, "button_not_found"],
    ] as const) {
      for (const step of ["lookup", "confirm"] as const) {
        const response = await ask(step, {
          buttonId,
          email: "again@example.com",
        });
        expect(response.status).toBe(400);
        expect(
          ErrorResponse.parse(await response.json()).error.details,
        ).toEqual([{ path: "buttonId", rule }]);
      }
    }
    const notEmail = await ask("lookup", {
      buttonId: buttons.returning,
      email: "not an email",
    });
    expect(notEmail.status).toBe(400);
  });

  test("shares D72's lookup limit with the confirmation: 10 a minute per iPad", async () => {
    limiterNow += 60_000;
    for (let i = 0; i < 5; i += 1) {
      const body = { buttonId: buttons.returning, email: "again@example.com" };
      expect((await ask("lookup", body, { holdClock: true })).status).toBe(200);
      expect((await ask("confirm", body, { holdClock: true })).status).toBe(
        200,
      );
    }
    expect(KIOSK_LIMITS.lookup.limit).toBe(10);
    const over = await ask(
      "lookup",
      { buttonId: buttons.returning, email: "again@example.com" },
      { holdClock: true },
    );
    expect(over.status).toBe(429);
    // Another iPad has its own.
    const other = await ask(
      "lookup",
      { buttonId: buttons.other, email: "again@example.com" },
      { deviceToken: otherToken, holdClock: true },
    );
    expect(other.status).toBe(200);
  });
});

describe("POST /api/kiosk/visitors/confirm (D64, D65)", () => {
  test("gives the details from last time, with the photo while it's kept", async () => {
    const visit = await signedIn(buttons.returning, {
      email: "confirm@example.com",
      name: "Jamie Confirm",
      company: "Example Pty Ltd",
      phone: "0400 000 444",
      photo,
    });
    const visitor = await confirmed("Confirm@Example.com");
    expect(visitor).toEqual({
      fullName: "Jamie Confirm",
      company: "Example Pty Ltd",
      phone: "0400 000 444",
      photo: expect.any(String) as string,
      photoStatus: "KEPT",
    });
    // The server's own re-encoding, as stored.
    const stored = await db.storedFile.findUniqueOrThrow({
      where: { id: visit.photoFileId ?? 0 },
    });
    expect(Buffer.from(visitor?.photo ?? "", "base64")).toEqual(
      readFileSync(join(config.filesDir, stored.path)),
    );
  });

  test("gives no photo once it has expired, or its file is gone, or there's none, and says which (D83)", async () => {
    const expired = await signedIn(buttons.returning, {
      email: "expired@example.com",
      photo,
    });
    await db.storedFile.update({
      where: { id: expired.photoFileId ?? 0 },
      data: { deleteAfter: new Date(Date.now() - 1000) },
    });
    expect(await confirmed("expired@example.com")).toMatchObject({
      photo: null,
      photoStatus: "EXPIRED",
    });
    // Still expired once brief 7's job deletes it, unlinking the record.
    await db.storedFile.delete({ where: { id: expired.photoFileId ?? 0 } });
    expect(await visitorAt(siteId, "expired@example.com")).toMatchObject({
      lastPhotoFileId: null,
    });
    expect((await confirmed("expired@example.com"))?.photoStatus).toBe(
      "EXPIRED",
    );

    const lost = await signedIn(buttons.returning, {
      email: "lost@example.com",
      photo,
    });
    const file = await db.storedFile.findUniqueOrThrow({
      where: { id: lost.photoFileId ?? 0 },
    });
    // Lost in a restore: photos aren't backed up (D75).
    unlinkSync(join(config.filesDir, file.path));
    expect(await confirmed("lost@example.com")).toMatchObject({
      photo: null,
      photoStatus: "EXPIRED",
    });

    await signedIn(buttons.returning, { email: "no-photo@example.com" });
    // Signed in before the button asked for a photo.
    expect(await confirmed("no-photo@example.com")).toMatchObject({
      photo: null,
      photoStatus: "NEVER_TAKEN",
      fullName: "Sam Visitor",
    });
  });

  test("logs nothing the visitor typed", async () => {
    logLines.length = 0;
    await lookedUp("quiet.visitor@example.com");
    await confirmed("again@example.com");
    const logged = logLines.join("\n");
    expect(logged).not.toContain("quiet.visitor");
    expect(logged).not.toContain("again@example.com");
  });
});

describe('"Use this photo": the kept photo in a sign-in (D64)', () => {
  test("is the visit's photo, the same file, with its retention running from when it was taken", async () => {
    const first = await signedIn(buttons.returning, {
      email: "reuse@example.com",
      photo,
    });
    const taken = await db.storedFile.findUniqueOrThrow({
      where: { id: first.photoFileId ?? 0 },
    });
    const files = await db.storedFile.count();

    const again = await signedIn(buttons.returning, {
      email: "Reuse@Example.com",
      photo: "KEPT",
    });
    expect(again.photoFileId).toBe(first.photoFileId);
    expect(await db.storedFile.count()).toBe(files);
    expect(
      await db.storedFile.findUniqueOrThrow({ where: { id: taken.id } }),
    ).toEqual(taken);
    expect(
      (await visitorAt(siteId, "reuse@example.com"))?.lastPhotoFileId,
    ).toBe(taken.id);
  });

  // Refused at the photo answer, so the kiosk asks for a new one, with
  // nothing saved.
  async function refusedKept(
    buttonId: number,
    given: Parameters<typeof answers>[1],
  ) {
    const body = answers(buttonId, { ...given, photo: "KEPT" });
    const before = await db.visit.count();
    limiterNow += 60_000;
    const response = await viaCaddy("POST", "/api/kiosk/sign-in", {
      body: { signInKey: newKey(), buttonId, answers: body },
      headers: kioskHeaders(token),
    });
    expect(response.status).toBe(400);
    const { error } = ErrorResponse.parse(await response.json());
    expect(error.details).toEqual([
      {
        path: `answers[${String(body.findIndex((a) => a.type === "PHOTO"))}].photo`,
        rule: "photo_expired",
      },
    ]);
    expect(await db.visit.count()).toBe(before);
  }

  test("is refused once the photo has expired, or its file is gone", async () => {
    const expired = await signedIn(buttons.returning, {
      email: "kept-expired@example.com",
      photo,
    });
    await db.storedFile.update({
      where: { id: expired.photoFileId ?? 0 },
      data: { deleteAfter: new Date(Date.now() - 1000) },
    });
    await refusedKept(buttons.returning, {
      email: "kept-expired@example.com",
    });

    const lost = await signedIn(buttons.returning, {
      email: "kept-lost@example.com",
      photo,
    });
    const file = await db.storedFile.findUniqueOrThrow({
      where: { id: lost.photoFileId ?? 0 },
    });
    unlinkSync(join(config.filesDir, file.path));
    await refusedKept(buttons.returning, { email: "kept-lost@example.com" });
  });

  test("is refused with no photo kept for the email, no email, or a button that doesn't remember visitors", async () => {
    await signedIn(buttons.returning, { email: "kept-none@example.com" });
    await refusedKept(buttons.returning, { email: "kept-none@example.com" });
    await refusedKept(buttons.returning, { email: "kept-unknown@example.com" });
    await refusedKept(buttons.returning, {});

    // Known, with a photo, but this button doesn't look anyone up.
    await signedIn(buttons.returning, {
      email: "kept-plain@example.com",
      photo,
    });
    await refusedKept(buttons.plain, { email: "kept-plain@example.com" });
    // Nor does another site's.
    const south = answers(buttons.other, {
      email: "kept-plain@example.com",
      photo: "KEPT",
    });
    limiterNow += 60_000;
    const response = await viaCaddy("POST", "/api/kiosk/sign-in", {
      body: { signInKey: newKey(), buttonId: buttons.other, answers: south },
      headers: kioskHeaders(otherToken),
    });
    expect(response.status).toBe(400);
    expect(
      ErrorResponse.parse(await response.json()).error.details?.[0]?.rule,
    ).toBe("photo_expired");
  });
});
