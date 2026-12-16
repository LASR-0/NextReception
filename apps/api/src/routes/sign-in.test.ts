import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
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
  KioskSignIn,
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
import { type VisitEvent, VisitEvents } from "../visit-events.js";
import { expectedOutAt } from "../sign-in.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";
import { kioskRoutes } from "./kiosk.js";

// Signing in at the kiosk (brief 3, E2), through the whole app, as an iPad
// reaches it through Caddy. The site's buttons are set up and published
// through the admin routes, as an admin would. Every site, person and
// visitor is invented.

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
  // A folder of its own, made before the tests.
  filesDir: mkdtempSync(join(tmpdir(), "nextreception-sign-in-")),
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};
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
// The sign-ins the live updates heard of (brief 5, B1).
const visitEvents = new VisitEvents();
const heard: VisitEvent[] = [];
visitEvents.subscribe((event) => heard.push(event));
// HRT's people and departments, as the sync would leave them.
const people: Record<"alex" | "jo" | "pat" | "dana", number> = {
  alex: 0,
  jo: 0,
  pat: 0,
  dana: 0,
};
const departments: Record<
  "engineering" | "payroll" | "archive" | "unmanaged" | "faraway",
  number
> = {
  engineering: 0,
  payroll: 0,
  archive: 0,
  unmanaged: 0,
  faraway: 0,
};
// The buttons, by what they're for.
const buttons: Record<
  | "visitor"
  | "peopleOnly"
  | "notify"
  | "delivery"
  | "photo"
  | "signOut"
  | "off"
  | "other",
  number
> = {
  visitor: 0,
  peopleOnly: 0,
  notify: 0,
  delivery: 0,
  photo: 0,
  signOut: 0,
  off: 0,
  other: 0,
};
let token: string;
let kiosk: KioskConfig;
// The rate limiter's clock. Each sign-in moves it on a minute, so the
// tests' many sign-ins from one iPad stay within D72's limit; the test of
// the limit itself holds it still.
let limiterNow = 0;

// A request through Caddy, with the headers given and nothing else.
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

const errorOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error;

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

const ordinary = {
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
} as const;
const question = (
  type: SaveButtonRequest["fields"][number]["type"],
  title: string,
  more: Partial<SaveButtonRequest["fields"][number]> = {},
): SaveButtonRequest["fields"][number] => ({
  type,
  title,
  placeholder: null,
  required: false,
  isActive: true,
  ...more,
});

async function addButton(
  atSite: number,
  button: Omit<SaveButtonRequest, keyof typeof ordinary> &
    Partial<SaveButtonRequest>,
): Promise<Button> {
  const response = await asAdmin(
    "POST",
    `/api/sites/${String(atSite)}/buttons`,
    { ...ordinary, ...button },
  );
  expect(response.status).toBe(201);
  return Button.parse(await response.json());
}

const publish = async (atSite = siteId) => {
  expect(
    (await asAdmin("POST", `/api/sites/${String(atSite)}/publish`)).status,
  ).toBe(200);
};

async function readConfig(): Promise<KioskConfig> {
  const response = await viaCaddy("GET", "/api/kiosk/config", {
    headers: kioskHeaders(token),
  });
  expect(response.status).toBe(200);
  return KioskConfig.parse(await response.json());
}

// The id of a button's question of this type, as the kiosk reads it.
function fieldId(buttonId: number, type: string, nth = 0): number {
  const button = kiosk.buttons.find((b) => b.id === buttonId);
  if (button === undefined || button.type === "SIGN_OUT") {
    throw new Error(`No button ${String(buttonId)} asking questions`);
  }
  const field = button.fields.filter((f) => f.type === type)[nth];
  if (field === undefined) throw new Error(`No ${type} question`);
  return field.id;
}
function courierId(name: string): number {
  const button = kiosk.buttons.find((b) => b.id === buttons.delivery);
  const courier =
    button?.type === "DELIVERY"
      ? button.couriers.find((c) => c.name === name)
      : undefined;
  if (courier === undefined) throw new Error(`No courier ${name}`);
  return courier.id;
}

let keys = 0;
const newKey = () => {
  keys += 1;
  return `test-sign-in-key-${String(keys).padStart(6, "0")}`;
};

const signIn = (
  body: Record<string, unknown>,
  headers: Record<string, string> = kioskHeaders(token),
  { holdClock = false } = {},
) => {
  if (!holdClock) limiterNow += 60_000;
  return viaCaddy("POST", "/api/kiosk/sign-in", {
    body: { signInKey: newKey(), ...body },
    headers,
  });
};

// The fewest answers the visitor button takes.
const visitorAnswers = () => [
  {
    type: "FULL_NAME",
    fieldId: fieldId(buttons.visitor, "FULL_NAME"),
    value: "Sam Visitor",
  },
  {
    type: "HOST",
    fieldId: fieldId(buttons.visitor, "HOST"),
    host: { kind: "PERSON", personId: people.alex },
  },
];

async function signedIn(body: Record<string, unknown>) {
  const response = await signIn(body);
  expect(response.status).toBe(201);
  const answer = KioskSignIn.parse(await response.json());
  const visit = await db.visit.findUniqueOrThrow({
    where: { id: answer.visitId },
    include: { answers: { orderBy: { position: "asc" } } },
  });
  return { answer, visit };
}

const counts = async () => ({
  visits: await db.visit.count(),
  answers: await db.visitAnswer.count(),
  // A refused or repeated sign-in queues no email (brief 4, C2).
  notifications: await db.notification.count(),
  storedFiles: await db.storedFile.count(),
  files: readdirSync(config.filesDir).length,
});

// Refused with this rule (at this path, if given), and nothing saved.
async function refused(
  body: Record<string, unknown>,
  rule: string,
  path?: string,
) {
  const before = await counts();
  const response = await signIn(body);
  expect(response.status).toBe(400);
  const error = await errorOf(response);
  expect(error.details).toContainEqual(
    path === undefined ? expect.objectContaining({ rule }) : { path, rule },
  );
  expect(await counts()).toEqual(before);
  return error;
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
  siteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: north.id,
        displayName: "Example North",
        timezone: "Australia/Brisbane",
        workdayEndsAt: "17:00",
      },
    })
  ).id;
  otherSiteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: south.id,
        displayName: "Example South",
        timezone: "Australia/Brisbane",
      },
    })
  ).id;

  const department = async (hrtId: number, name: string, isActive = true) =>
    (
      await db.department.create({
        data: { hrtId, name, level: 1, isActive, syncedAt },
      })
    ).id;
  departments.engineering = await department(10, "Engineering");
  departments.payroll = await department(11, "Payroll");
  departments.archive = await department(12, "Archive", false);
  departments.unmanaged = await department(13, "Unmanaged");
  departments.faraway = await department(14, "Faraway");
  await db.siteHiddenDepartment.create({
    data: { siteId, departmentId: departments.payroll },
  });

  const person = async (
    hrtId: number,
    firstName: string,
    lastName: string,
    locationId: number,
    isActive = true,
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
          departmentId: departments.engineering,
          locationId,
          isActive,
          derivedEmail: `${firstName.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  people.alex = await person(100, "Alex", "Example", north.id);
  people.jo = await person(101, "Jo", "Sample", south.id);
  people.pat = await person(102, "Pat", "Gone", north.id, false);
  people.dana = await person(103, "Dana", "Dispatch", north.id);
  // The kiosk shows only departments with an HRT manager (D84).
  for (const departmentId of [departments.engineering, departments.payroll]) {
    await db.departmentManager.create({
      data: { departmentId, personId: people.alex, syncedAt },
    });
  }
  // Managed only from the other site, so not offered here (D86).
  await db.departmentManager.create({
    data: {
      departmentId: departments.faraway,
      personId: people.jo,
      syncedAt,
    },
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

  buttons.visitor = (
    await addButton(siteId, {
      type: "CHECK_IN",
      internalName: "Visitor sign-in",
      label: "Visiting someone",
      hostScope: "BOTH",
      fields: [
        question("FULL_NAME", "Your full name", { required: true }),
        question("COMPANY", "Your company"),
        question("EMAIL", "Your email"),
        question("PHONE", "Your mobile"),
        question("HOST", "Who are you here to see?", { required: true }),
        question("TEXT", "Anything we should know?"),
        question("YES_NO", "Have you been inducted?"),
        question("CHOICE", "Your vehicle", { options: ["Car", "Truck"] }),
        question("NUMBER", "How many in your group?"),
        question("DATE", "Your induction date"),
        question("TEXT", "Switched off", { isActive: false, required: true }),
      ],
    })
  ).id;
  buttons.peopleOnly = (
    await addButton(siteId, {
      type: "CHECK_IN",
      internalName: "Interview",
      label: "Here for an interview",
      hostScope: "PEOPLE",
      defaultVisitMinutes: 90,
      fields: [
        question("FULL_NAME", "Your full name", { required: true }),
        question("HOST", "Who are you meeting?", { required: true }),
      ],
    })
  ).id;
  buttons.notify = (
    await addButton(siteId, {
      type: "NOTIFY",
      internalName: "Contractors",
      label: "Contractor",
      fields: [question("FULL_NAME", "Your full name", { required: true })],
      recipients: [
        { kind: "PERSON", personId: people.dana, role: "RECIPIENT" },
      ],
    })
  ).id;
  buttons.delivery = (
    await addButton(siteId, {
      type: "DELIVERY",
      internalName: "Deliveries",
      label: "Delivery",
      hostScope: "BOTH",
      fields: [
        question("FULL_NAME", "Your name", { required: true }),
        question("COURIER", "Which courier?", { required: true }),
        question("HOST", "Who is it for?", { required: true }),
      ],
      couriers: [
        { name: "Parcel Co", routing: "DISPATCH", isActive: true },
        { name: "Someone else", routing: "RECIPIENT", isActive: true },
        { name: "Retired Freight", routing: "DISPATCH", isActive: false },
      ],
      recipients: [
        { kind: "PERSON", personId: people.dana, role: "RECIPIENT" },
      ],
    })
  ).id;
  buttons.photo = (
    await addButton(siteId, {
      type: "NOTIFY",
      internalName: "Photo visitors",
      label: "With a photo",
      fields: [
        question("FULL_NAME", "Your full name", { required: true }),
        question("PHOTO", "Your photo", { required: true }),
      ],
      recipients: [
        { kind: "PERSON", personId: people.dana, role: "RECIPIENT" },
      ],
    })
  ).id;
  buttons.signOut = (
    await addButton(siteId, {
      type: "SIGN_OUT",
      internalName: "Sign out",
      label: "Leaving",
      description: null,
      fields: [],
    })
  ).id;
  buttons.off = (
    await addButton(siteId, {
      type: "NOTIFY",
      internalName: "Old button",
      label: "Old",
      fields: [question("FULL_NAME", "Your full name", { required: true })],
      recipients: [
        { kind: "PERSON", personId: people.dana, role: "RECIPIENT" },
      ],
    })
  ).id;
  expect(
    (await asAdmin("POST", `/api/buttons/${String(buttons.off)}/deactivate`))
      .status,
  ).toBe(200);
  buttons.other = (
    await addButton(otherSiteId, {
      type: "NOTIFY",
      internalName: "South visitors",
      label: "Visiting",
      fields: [question("FULL_NAME", "Your full name", { required: true })],
      recipients: [{ kind: "PERSON", personId: people.jo, role: "RECIPIENT" }],
    })
  ).id;
  await publish(siteId);
  await publish(otherSiteId);

  token = await pairedDevice(siteId, "Front desk");
  kiosk = await readConfig();
});
afterAll(async () => {
  server.close();
  await testDb.close();
  rmSync(config.filesDir, { recursive: true, force: true });
});

describe("POST /api/kiosk/sign-in", () => {
  test("signs a visitor in with every kind of answer, keeping snapshots in the button's order", async () => {
    const before = Date.now();
    const { answer, visit } = await signedIn({
      buttonId: buttons.visitor,
      // In any order: they're kept in the button's.
      answers: [
        {
          type: "DATE",
          fieldId: fieldId(buttons.visitor, "DATE"),
          value: "2026-11-30",
        },
        ...visitorAnswers(),
        {
          type: "COMPANY",
          fieldId: fieldId(buttons.visitor, "COMPANY"),
          value: " Example Pty Ltd ",
        },
        {
          type: "EMAIL",
          fieldId: fieldId(buttons.visitor, "EMAIL"),
          value: "Sam.Visitor@Example.com",
        },
        {
          type: "PHONE",
          fieldId: fieldId(buttons.visitor, "PHONE"),
          value: "0400 000 000",
        },
        {
          type: "TEXT",
          fieldId: fieldId(buttons.visitor, "TEXT"),
          value: "Here for the <b>audit</b>",
        },
        {
          type: "YES_NO",
          fieldId: fieldId(buttons.visitor, "YES_NO"),
          value: true,
        },
        {
          type: "CHOICE",
          fieldId: fieldId(buttons.visitor, "CHOICE"),
          value: "Truck",
        },
        {
          type: "NUMBER",
          fieldId: fieldId(buttons.visitor, "NUMBER"),
          value: 3,
        },
      ],
    });
    expect(answer).toEqual({
      visitId: visit.id,
      hostName: "Alex Example",
      toldCount: 1,
      toldFirstName: "Alex",
    });
    expect(visit).toMatchObject({
      siteId,
      buttonId: buttons.visitor,
      buttonName: "Visitor sign-in",
      buttonLabel: "Visiting someone",
      buttonType: "CHECK_IN",
      visitorName: "Sam Visitor",
      visitorCompany: "Example Pty Ltd",
      hostPersonId: people.alex,
      hostDepartmentId: null,
      hostName: "Alex Example",
      deliveryCompanyId: null,
      courierName: null,
      photoFileId: null,
      status: "SIGNED_IN",
      signedOutAt: null,
      signOutMethod: null,
      signedOutBy: null,
      visitorId: null,
    });
    expect(visit.signedInAt.getTime()).toBeGreaterThanOrEqual(before);
    // D79: no length on the button, so the site's working day end, or its
    // end-of-day sign-out once that's passed.
    expect(visit.expectedOutAt).toEqual(
      expectedOutAt(visit.signedInAt, null, {
        timezone: "Australia/Brisbane",
        workdayEndsAt: "17:00",
        endOfDaySignOut: "23:59",
      }),
    );
    // VISIT_RETENTION_DAYS, 365 by default (D74).
    expect(visit.deleteAfter.getTime()).toBe(
      visit.signedInAt.getTime() + 365 * 86_400_000,
    );
    expect(
      visit.answers.map(({ fieldType, title, position, value }) => ({
        fieldType,
        title,
        position,
        value,
      })),
    ).toEqual([
      {
        fieldType: "FULL_NAME",
        title: "Your full name",
        position: 0,
        value: "Sam Visitor",
      },
      {
        fieldType: "COMPANY",
        title: "Your company",
        position: 1,
        value: "Example Pty Ltd",
      },
      {
        fieldType: "EMAIL",
        title: "Your email",
        position: 2,
        value: "sam.visitor@example.com",
      },
      {
        fieldType: "PHONE",
        title: "Your mobile",
        position: 3,
        value: "0400 000 000",
      },
      {
        fieldType: "HOST",
        title: "Who are you here to see?",
        position: 4,
        value: "Alex Example",
      },
      // Kept as typed: it's only ever shown as text.
      {
        fieldType: "TEXT",
        title: "Anything we should know?",
        position: 5,
        value: "Here for the <b>audit</b>",
      },
      {
        fieldType: "YES_NO",
        title: "Have you been inducted?",
        position: 6,
        value: "yes",
      },
      {
        fieldType: "CHOICE",
        title: "Your vehicle",
        position: 7,
        value: "Truck",
      },
      {
        fieldType: "NUMBER",
        title: "How many in your group?",
        position: 8,
        value: "3",
      },
      {
        fieldType: "DATE",
        title: "Your induction date",
        position: 9,
        value: "2026-11-30",
      },
    ]);
    expect(visit.answers.every((a) => a.fieldId !== null)).toBe(true);
  });

  test("records a department picked, and someone based at another site", async () => {
    const { answer, visit } = await signedIn({
      buttonId: buttons.visitor,
      answers: [
        visitorAnswers()[0],
        {
          type: "HOST",
          fieldId: fieldId(buttons.visitor, "HOST"),
          host: { kind: "DEPARTMENT", departmentId: departments.engineering },
        },
      ],
    });
    expect(answer.hostName).toBe("Engineering");
    expect(visit).toMatchObject({
      hostPersonId: null,
      hostDepartmentId: departments.engineering,
      hostName: "Engineering",
    });

    const elsewhere = await signedIn({
      buttonId: buttons.visitor,
      answers: [
        visitorAnswers()[0],
        {
          type: "HOST",
          fieldId: fieldId(buttons.visitor, "HOST"),
          host: { kind: "PERSON", personId: people.jo },
        },
      ],
    });
    expect(elsewhere.visit.hostPersonId).toBe(people.jo);
  });

  test("ends the visit window after the button's own length (D79)", async () => {
    const { visit } = await signedIn({
      buttonId: buttons.peopleOnly,
      answers: [
        {
          type: "FULL_NAME",
          fieldId: fieldId(buttons.peopleOnly, "FULL_NAME"),
          value: "Sam Visitor",
        },
        {
          type: "HOST",
          fieldId: fieldId(buttons.peopleOnly, "HOST"),
          host: { kind: "PERSON", personId: people.alex },
        },
      ],
    });
    expect(visit.expectedOutAt?.getTime()).toBe(
      visit.signedInAt.getTime() + 90 * 60_000,
    );
  });

  test("tells a notify button's own people, and names the button on the Thanks screen", async () => {
    const { answer, visit } = await signedIn({
      buttonId: buttons.notify,
      answers: [
        {
          type: "FULL_NAME",
          fieldId: fieldId(buttons.notify, "FULL_NAME"),
          value: "Sam Visitor",
        },
      ],
    });
    expect(answer.hostName).toBe("Contractor");
    expect(visit).toMatchObject({
      buttonType: "NOTIFY",
      hostPersonId: null,
      hostDepartmentId: null,
      hostName: null,
      status: "SIGNED_IN",
    });
  });

  test("signs a delivery to dispatch out as it's made, with its courier and no host", async () => {
    const { answer, visit } = await signedIn({
      buttonId: buttons.delivery,
      answers: [
        {
          type: "FULL_NAME",
          fieldId: fieldId(buttons.delivery, "FULL_NAME"),
          value: "Drew Driver",
        },
        {
          type: "COURIER",
          fieldId: fieldId(buttons.delivery, "COURIER"),
          courierId: courierId("Parcel Co"),
        },
      ],
    });
    expect(answer.hostName).toBe("Delivery");
    expect(visit).toMatchObject({
      buttonType: "DELIVERY",
      deliveryCompanyId: courierId("Parcel Co"),
      courierName: "Parcel Co",
      hostPersonId: null,
      hostDepartmentId: null,
      hostName: null,
      // Couriers don't sign in (D82): recorded, never on site.
      status: "DELIVERED",
      expectedOutAt: null,
      signedOutAt: null,
      signOutMethod: null,
      signedOutBy: null,
    });
    expect(visit.answers.map((a) => [a.fieldType, a.value])).toEqual([
      ["FULL_NAME", "Drew Driver"],
      ["COURIER", "Parcel Co"],
    ]);
    // On the Visits page too, so the live updates hear of it.
    expect(heard.at(-1)).toEqual({
      visitId: visit.id,
      siteId,
      change: "SIGNED_IN",
    });
  });

  test("records a delivery that asks no name, with none (D87)", async () => {
    const nameless = (
      await addButton(siteId, {
        type: "DELIVERY",
        internalName: "Nameless deliveries",
        label: "Parcels",
        fields: [question("COURIER", "Which courier?", { required: true })],
        couriers: [
          { name: "Quiet Freight", routing: "DISPATCH", isActive: true },
        ],
        recipients: [
          { kind: "PERSON", personId: people.dana, role: "RECIPIENT" },
        ],
      })
    ).id;
    await publish();
    kiosk = await readConfig();
    const courier = await db.deliveryCompany.findFirstOrThrow({
      where: { name: "Quiet Freight" },
    });
    const { visit } = await signedIn({
      buttonId: nameless,
      answers: [
        {
          type: "COURIER",
          fieldId: fieldId(nameless, "COURIER"),
          courierId: courier.id,
        },
      ],
    });
    expect(visit).toMatchObject({
      buttonType: "DELIVERY",
      visitorName: "",
      courierName: "Quiet Freight",
      status: "DELIVERED",
    });
  });

  test("records the person or department picked for a courier going to them (D66)", async () => {
    const deliverTo = (host: Record<string, unknown>) =>
      signedIn({
        buttonId: buttons.delivery,
        answers: [
          {
            type: "FULL_NAME",
            fieldId: fieldId(buttons.delivery, "FULL_NAME"),
            value: "Drew Driver",
          },
          {
            type: "COURIER",
            fieldId: fieldId(buttons.delivery, "COURIER"),
            courierId: courierId("Someone else"),
          },
          { type: "HOST", fieldId: fieldId(buttons.delivery, "HOST"), host },
        ],
      });
    const toPerson = await deliverTo({ kind: "PERSON", personId: people.alex });
    expect(toPerson.answer.hostName).toBe("Alex Example");
    expect(toPerson.visit).toMatchObject({
      hostPersonId: people.alex,
      courierName: "Someone else",
      status: "DELIVERED",
    });
    const toDepartment = await deliverTo({
      kind: "DEPARTMENT",
      departmentId: departments.engineering,
    });
    expect(toDepartment.visit.hostDepartmentId).toBe(departments.engineering);
  });

  test("gives a repeated sign-in key the first visit's answer, and makes no second visit (D76)", async () => {
    const body = {
      signInKey: "E621E1F8-C36C-495A-93FC-0C247A3E6E5F",
      buttonId: buttons.visitor,
      answers: visitorAnswers(),
    };
    const first = await signIn(body);
    expect(first.status).toBe(201);
    const firstAnswer = KioskSignIn.parse(await first.json());
    const before = await counts();
    const heardBefore = heard.length;
    expect(heard.at(-1)).toEqual({
      visitId: firstAnswer.visitId,
      siteId,
      change: "SIGNED_IN",
    });

    // Sent again, even changed, it's the same sign-in.
    const again = await signIn({ ...body, answers: [] });
    expect(again.status).toBe(201);
    expect(KioskSignIn.parse(await again.json())).toEqual(firstAnswer);
    expect(await counts()).toEqual(before);
    // Nothing new, so nothing heard.
    expect(heard).toHaveLength(heardBefore);

    // Both at once still make one.
    const raced = { ...body, signInKey: newKey() };
    const both = await Promise.all([signIn(raced), signIn(raced)]);
    const visitIds = await Promise.all(
      both.map(async (r) => KioskSignIn.parse(await r.json()).visitId),
    );
    expect(visitIds[0]).toBe(visitIds[1]);
    expect(heard).toHaveLength(heardBefore + 1);

    // The key is the device's own: another iPad's is another sign-in.
    const otherToken = await pairedDevice(siteId, "Side door");
    const other = await signIn(body, kioskHeaders(otherToken));
    expect(other.status).toBe(201);
    expect(KioskSignIn.parse(await other.json()).visitId).not.toBe(
      firstAnswer.visitId,
    );
  });

  test("links the visit only to what still exists, keeping the published snapshots (D67, D68)", async () => {
    // A button set up and published, then deleted in the draft.
    const goneButton = (
      await addButton(siteId, {
        type: "NOTIFY",
        internalName: "Soon gone",
        label: "Soon gone",
        fields: [
          question("FULL_NAME", "Name, please", { required: true }),
          question("TEXT", "Why?"),
        ],
        recipients: [
          { kind: "PERSON", personId: people.dana, role: "RECIPIENT" },
        ],
      })
    ).id;
    await publish();
    kiosk = await readConfig();
    const answers = [
      {
        type: "FULL_NAME",
        fieldId: fieldId(goneButton, "FULL_NAME"),
        value: "Sam Visitor",
      },
      {
        type: "TEXT",
        fieldId: fieldId(goneButton, "TEXT"),
        value: "A meeting",
      },
    ];
    expect(
      (await asAdmin("DELETE", `/api/buttons/${String(goneButton)}`)).status,
    ).toBe(204);

    // The kiosk still shows what was published, so the sign-in works.
    const { visit } = await signedIn({ buttonId: goneButton, answers });
    expect(visit).toMatchObject({
      buttonId: null,
      buttonName: "Soon gone",
      buttonLabel: "Soon gone",
    });
    expect(visit.answers.map((a) => [a.fieldId, a.title, a.value])).toEqual([
      [null, "Name, please", "Sam Visitor"],
      [null, "Why?", "A meeting"],
    ]);
    await publish();
    kiosk = await readConfig();
  });

  test("goes by what was published, not the draft", async () => {
    // A required question added since publishing isn't asked yet.
    const newField = await db.buttonField.create({
      data: {
        buttonId: buttons.notify,
        fieldType: "TEXT",
        position: 1,
        title: "Newly asked",
        required: true,
      },
    });

    // Not required yet, and not an answer the kiosk could give.
    const nameOnly = [
      {
        type: "FULL_NAME",
        fieldId: fieldId(buttons.notify, "FULL_NAME"),
        value: "Sam Visitor",
      },
    ];
    await signedIn({ buttonId: buttons.notify, answers: nameOnly });
    await refused(
      {
        buttonId: buttons.notify,
        answers: [
          ...nameOnly,
          { type: "TEXT", fieldId: newField.id, value: "Hello" },
        ],
      },
      "question_not_found",
      "answers[1].fieldId",
    );

    // Published, it is.
    await publish();
    kiosk = await readConfig();
    await refused(
      { buttonId: buttons.notify, answers: nameOnly },
      "answer_required",
      "answers",
    );
  });

  test("is a 404 at a site never published", async () => {
    const location = await db.location.create({
      data: {
        hrtId: 3,
        name: "Example East",
        state: "QLD",
        timezone: "Australia/Brisbane",
        isActive: true,
        syncedAt: new Date(),
      },
    });
    const east = await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: location.id,
        displayName: "Example East",
        timezone: "Australia/Brisbane",
      },
    });
    const eastToken = await pairedDevice(east.id, "East desk");
    const response = await signIn(
      { buttonId: buttons.notify, answers: [] },
      kioskHeaders(eastToken),
    );
    expect(response.status).toBe(404);
    expect((await errorOf(response)).message).toMatch(/published/);
  });

  test("needs the configuration version and a device token", async () => {
    const noVersion = await signIn(
      { buttonId: buttons.notify, answers: [] },
      { Authorization: `Bearer ${token}` },
    );
    expect(noVersion.status).toBe(400);
    expect((await errorOf(noVersion)).details).toEqual([
      { path: "Kiosk-Config-Version", rule: "config_version" },
    ]);

    const noToken = await signIn(
      { buttonId: buttons.notify, answers: [] },
      { "Kiosk-Config-Version": "1", "X-User-Email": "admin@example.org" },
    );
    expect(noToken.status).toBe(401);
  });

  test(`allows a device ${String(KIOSK_LIMITS.signIn.limit)} sign-ins a minute (D72)`, async () => {
    const busyToken = await pairedDevice(siteId, "Busy desk");
    const statuses: number[] = [];
    for (let i = 0; i <= KIOSK_LIMITS.signIn.limit; i += 1) {
      // Malformed, so quick: the limit counts before the body is read.
      statuses.push(
        (
          await signIn({ buttonId: 0, answers: [] }, kioskHeaders(busyToken), {
            holdClock: i > 0,
          })
        ).status,
      );
    }
    expect(statuses.slice(0, -1).every((s) => s === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  test("logs nothing a visitor typed", async () => {
    logLines.length = 0;
    await signedIn({
      buttonId: buttons.visitor,
      answers: [
        {
          type: "FULL_NAME",
          fieldId: fieldId(buttons.visitor, "FULL_NAME"),
          value: "Quinn Unlogged",
        },
        visitorAnswers()[1],
        {
          type: "EMAIL",
          fieldId: fieldId(buttons.visitor, "EMAIL"),
          value: "quinn.unlogged@example.com",
        },
        {
          type: "PHONE",
          fieldId: fieldId(buttons.visitor, "PHONE"),
          value: "0499 123 987",
        },
        {
          type: "TEXT",
          fieldId: fieldId(buttons.visitor, "TEXT"),
          value: "Secret plans",
        },
      ],
    });
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [
          {
            type: "FULL_NAME",
            fieldId: fieldId(buttons.visitor, "FULL_NAME"),
            value: "Quinn Unlogged",
          },
        ],
      },
      "answer_required",
    );
    expect(logLines.length).toBeGreaterThan(0);
    const logs = logLines.join("\n");
    for (const typed of [
      "Quinn",
      "Unlogged",
      "quinn.unlogged",
      "0499",
      "Secret plans",
      "test-sign-in-key",
    ]) {
      expect(logs).not.toContain(typed);
    }
  });
});

describe("the arrival emails a sign-in queues (brief 4, C2)", () => {
  const arrivals = (visitId: number) =>
    db.notification.findMany({
      where: { visitId },
      orderBy: { id: "asc" },
      select: {
        kind: true,
        status: true,
        personId: true,
        toEmail: true,
        routeNote: true,
      },
    });

  test("queues one for the host picked, in the sign-in's transaction, and names them to the kiosk (D94)", async () => {
    const { answer, visit } = await signedIn({
      buttonId: buttons.visitor,
      answers: visitorAnswers(),
    });
    expect(await arrivals(visit.id)).toEqual([
      {
        kind: "ARRIVAL",
        status: "QUEUED",
        personId: people.alex,
        toEmail: "alex@example.org",
        routeNote: "The host picked",
      },
    ]);
    expect(answer).toMatchObject({ toldCount: 1, toldFirstName: "Alex" });
  });

  test("tells a dispatch courier's list", async () => {
    const { answer, visit } = await signedIn({
      buttonId: buttons.delivery,
      answers: [
        {
          type: "FULL_NAME",
          fieldId: fieldId(buttons.delivery, "FULL_NAME"),
          value: "Drew Driver",
        },
        {
          type: "COURIER",
          fieldId: fieldId(buttons.delivery, "COURIER"),
          courierId: courierId("Parcel Co"),
        },
      ],
    });
    expect((await arrivals(visit.id)).map((n) => n.toEmail)).toEqual([
      "dana@example.org",
    ]);
    expect(answer).toMatchObject({ toldCount: 1, toldFirstName: "Dana" });
  });

  test("names nobody when several were told", async () => {
    await db.departmentManager.create({
      data: {
        departmentId: departments.engineering,
        personId: people.dana,
        syncedAt: new Date("2026-12-01T00:00:00Z"),
      },
    });
    try {
      const { answer, visit } = await signedIn({
        buttonId: buttons.visitor,
        answers: [
          visitorAnswers()[0],
          {
            type: "HOST",
            fieldId: fieldId(buttons.visitor, "HOST"),
            host: {
              kind: "DEPARTMENT",
              departmentId: departments.engineering,
            },
          },
        ],
      });
      expect((await arrivals(visit.id)).map((n) => n.toEmail).sort()).toEqual([
        "alex@example.org",
        "dana@example.org",
      ]);
      expect(answer).toMatchObject({ toldCount: 2, toldFirstName: null });
    } finally {
      await db.departmentManager.deleteMany({
        where: {
          departmentId: departments.engineering,
          personId: people.dana,
        },
      });
    }
  });

  test("says nobody was told when the host is away with no backup or fallback, still signing them in", async () => {
    await db.awayPeriod.create({
      data: {
        personId: people.alex,
        firstDay: "2000-01-01",
        lastDay: "2999-12-31",
        setVia: "DASHBOARD",
        setBy: "alex@example.org",
      },
    });
    try {
      const { answer, visit } = await signedIn({
        buttonId: buttons.visitor,
        answers: visitorAnswers(),
      });
      expect(visit.status).toBe("SIGNED_IN");
      expect(await arrivals(visit.id)).toEqual([]);
      expect(answer).toMatchObject({ toldCount: 0, toldFirstName: null });
    } finally {
      await db.awayPeriod.deleteMany({ where: { personId: people.alex } });
    }
  });
});

describe("a sign-in that breaks a rule is refused, naming it, with nothing saved", () => {
  const name = () => visitorAnswers()[0];
  const host = (pick: Record<string, unknown>) => ({
    type: "HOST",
    fieldId: fieldId(buttons.visitor, "HOST"),
    host: pick,
  });

  test("a button the kiosk doesn't offer: unknown, switched off, another site's, or sign-out", async () => {
    for (const buttonId of [999_999, buttons.off, buttons.other]) {
      await refused({ buttonId, answers: [] }, "button_not_found", "buttonId");
    }
    await refused(
      { buttonId: buttons.signOut, answers: [] },
      "sign_out_button",
      "buttonId",
    );
  });

  test("an answer to a question the button doesn't ask, or doesn't ask now", async () => {
    const off = await db.buttonField.findFirstOrThrow({
      where: { buttonId: buttons.visitor, title: "Switched off" },
    });
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [
          ...visitorAnswers(),
          { type: "TEXT", fieldId: off.id, value: "Hello" },
        ],
      },
      "question_not_found",
      "answers[2].fieldId",
    );
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [
          ...visitorAnswers(),
          {
            type: "TEXT",
            fieldId: fieldId(buttons.peopleOnly, "FULL_NAME"),
            value: "Hello",
          },
        ],
      },
      "question_not_found",
      "answers[2].fieldId",
    );
  });

  test("an answer of the wrong kind, or the same question twice", async () => {
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [
          ...visitorAnswers(),
          {
            type: "TEXT",
            fieldId: fieldId(buttons.visitor, "YES_NO"),
            value: "yes",
          },
        ],
      },
      "answer_wrong_type",
      "answers[2].type",
    );
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [...visitorAnswers(), { ...name(), value: "Someone Else" }],
      },
      "answered_twice",
      "answers[2].fieldId",
    );
  });

  test("a choice that isn't one of the options", async () => {
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [
          ...visitorAnswers(),
          {
            type: "CHOICE",
            fieldId: fieldId(buttons.visitor, "CHOICE"),
            value: "Bicycle",
          },
        ],
      },
      "not_an_option",
      "answers[2].value",
    );
  });

  test("a required question unanswered, named in the message", async () => {
    const error = await refused(
      { buttonId: buttons.visitor, answers: [name()] },
      "answer_required",
      "answers",
    );
    expect(error.message).toBe('"Who are you here to see?" needs an answer.');
    const photo = await refused(
      {
        buttonId: buttons.photo,
        answers: [
          {
            type: "FULL_NAME",
            fieldId: fieldId(buttons.photo, "FULL_NAME"),
            value: "Sam Visitor",
          },
        ],
      },
      "answer_required",
      "answers",
    );
    expect(photo.message).toBe('"Your photo" needs an answer.');
  });

  test("a host outside the question's scope", async () => {
    await refused(
      {
        buttonId: buttons.peopleOnly,
        answers: [
          {
            type: "FULL_NAME",
            fieldId: fieldId(buttons.peopleOnly, "FULL_NAME"),
            value: "Sam Visitor",
          },
          {
            type: "HOST",
            fieldId: fieldId(buttons.peopleOnly, "HOST"),
            host: { kind: "DEPARTMENT", departmentId: departments.engineering },
          },
        ],
      },
      "host_not_in_scope",
      "answers[1].host",
    );
  });

  test("a host the kiosk doesn't offer: someone inactive or unknown, a department hidden here, inactive, with no HRT manager (D84) or managed only from another site (D86)", async () => {
    for (const pick of [
      { kind: "PERSON", personId: people.pat },
      { kind: "PERSON", personId: 999_999 },
      { kind: "DEPARTMENT", departmentId: departments.payroll },
      { kind: "DEPARTMENT", departmentId: departments.archive },
      { kind: "DEPARTMENT", departmentId: departments.unmanaged },
      { kind: "DEPARTMENT", departmentId: departments.faraway },
    ]) {
      await refused(
        { buttonId: buttons.visitor, answers: [name(), host(pick)] },
        "host_not_found",
        "answers[1].host",
      );
    }
  });

  test("a courier that's switched off, or another button's", async () => {
    const retired = await db.deliveryCompany.findFirstOrThrow({
      where: { name: "Retired Freight" },
    });
    for (const id of [retired.id, 999_999]) {
      await refused(
        {
          buttonId: buttons.delivery,
          answers: [
            {
              type: "FULL_NAME",
              fieldId: fieldId(buttons.delivery, "FULL_NAME"),
              value: "Drew Driver",
            },
            {
              type: "COURIER",
              fieldId: fieldId(buttons.delivery, "COURIER"),
              courierId: id,
            },
          ],
        },
        "courier_not_found",
        "answers[1].courierId",
      );
    }
  });

  test("a delivery whose host doesn't follow its courier (D66), or with no courier", async () => {
    const driver = {
      type: "FULL_NAME",
      fieldId: fieldId(buttons.delivery, "FULL_NAME"),
      value: "Drew Driver",
    };
    const courier = (courierName: string) => ({
      type: "COURIER",
      fieldId: fieldId(buttons.delivery, "COURIER"),
      courierId: courierId(courierName),
    });
    const forAlex = {
      type: "HOST",
      fieldId: fieldId(buttons.delivery, "HOST"),
      host: { kind: "PERSON", personId: people.alex },
    };
    const toRecipient = await refused(
      {
        buttonId: buttons.delivery,
        answers: [driver, courier("Someone else")],
      },
      "answer_required",
      "answers",
    );
    expect(toRecipient.message).toBe('"Who is it for?" needs an answer.');
    await refused(
      {
        buttonId: buttons.delivery,
        answers: [driver, courier("Parcel Co"), forAlex],
      },
      "host_not_asked",
      "answers[2].host",
    );
    // The courier question isn't marked required, but a delivery can't go
    // anywhere without one.
    const noCourier = await refused(
      { buttonId: buttons.delivery, answers: [driver] },
      "answer_required",
      "answers",
    );
    expect(noCourier.message).toBe('"Which courier?" needs an answer.');
  });

  test("answers that aren't well formed", async () => {
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [{ ...name(), value: "Sam\u0007" }, visitorAnswers()[1]],
      },
      "control_character",
      "answers[0].value",
    );
    await refused(
      {
        buttonId: buttons.visitor,
        answers: [{ type: "SIGNATURE", fieldId: 1 }],
      },
      "not_allowed",
    );
    await refused(
      { buttonId: buttons.visitor, answers: visitorAnswers(), extra: true },
      "unknown_field",
      "extra",
    );
  });
});

describe("a sign-in with a photo (D63)", () => {
  // A phone's photo: 1600 by 1200, with a location in its EXIF. Noise
  // makes it large, as a real photo is, and over the API's usual limit.
  const phonePhoto = () =>
    sharp({
      create: {
        width: 1600,
        height: 1200,
        channels: 3,
        // Required by sharp's types; the noise replaces it.
        background: "#808080",
        noise: { type: "gaussian", mean: 128, sigma: 40 },
      },
    })
      .jpeg({ quality: 95 })
      .withExif({
        IFD0: { Make: "Example Camera" },
        IFD3: {
          GPSLatitudeRef: "S",
          GPSLatitude: "27/1 28/1 0/1",
          GPSLongitudeRef: "E",
          GPSLongitude: "153/1 1/1 0/1",
        },
      })
      .toBuffer();
  let photo: string;
  beforeAll(async () => {
    photo = (await phonePhoto()).toString("base64");
  });

  const withPhoto = (jpeg: string, more: Record<string, unknown>[] = []) => ({
    buttonId: buttons.photo,
    answers: [
      {
        type: "FULL_NAME",
        fieldId: fieldId(buttons.photo, "FULL_NAME"),
        value: "Sam Visitor",
      },
      {
        type: "PHOTO",
        fieldId: fieldId(buttons.photo, "PHOTO"),
        photo: { kind: "TAKEN", jpeg },
      },
      ...more,
    ],
  });

  test("keeps the server's own re-encoding, with no metadata, as the visit's photo", async () => {
    expect(photo.length).toBeGreaterThan(config.bodyLimitBytes);
    const { visit } = await signedIn(withPhoto(photo));
    expect(visit.photoFileId).not.toBeNull();
    // The photo is the visit's own, so no answer row holds it.
    expect(visit.answers.map((a) => a.fieldType)).toEqual(["FULL_NAME"]);

    const stored = await db.storedFile.findUniqueOrThrow({
      where: { id: visit.photoFileId ?? 0 },
    });
    expect(stored).toMatchObject({
      kind: "VISITOR_PHOTO",
      mimeType: "image/jpeg",
      createdAt: visit.signedInAt,
    });
    // PHOTO_RETENTION_DAYS, 183 by default (D64).
    expect(stored.deleteAfter?.getTime()).toBe(
      visit.signedInAt.getTime() + 183 * 86_400_000,
    );
    const file = join(config.filesDir, stored.path);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(file).size).toBe(stored.bytes);
    const kept = await sharp(file).metadata();
    expect(kept).toMatchObject({ format: "jpeg", width: 800, height: 600 });
    expect(kept.exif).toBeUndefined();
  });

  test("leaves nothing behind when the sign-in is refused", async () => {
    // Anything at all wrong with the rest of it.
    await refused(
      withPhoto(photo, [
        {
          type: "TEXT",
          fieldId: fieldId(buttons.visitor, "TEXT"),
          value: "Not this button's question",
        },
      ]),
      "question_not_found",
      "answers[2].fieldId",
    );
  });

  test("refuses a photo that isn't a JPEG, isn't base64 or is too large, naming it", async () => {
    const png = (
      await sharp({
        create: { width: 10, height: 10, channels: 3, background: "#fff" },
      })
        .png()
        .toBuffer()
    ).toString("base64");
    await refused(withPhoto(png), "photo_not_jpeg", "answers[1].photo.jpeg");
    await refused(
      withPhoto("not base64!"),
      "photo_not_base64",
      "answers[1].photo.jpeg",
    );
    // Over 4 MB once decoded, though within the route's limit.
    await refused(
      withPhoto("A".repeat(Math.ceil((4 * 1024 * 1024) / 3) * 4 + 4)),
      "photo_too_large",
      "answers[1].photo.jpeg",
    );
  });

  test("refuses a request over the route's own limit, saving nothing", async () => {
    const before = await counts();
    const response = await signIn(withPhoto("A".repeat(6.5 * 1024 * 1024)));
    expect(response.status).toBe(413);
    expect(await counts()).toEqual(before);
  });

  test("reads a large body only once the device's token is checked", async () => {
    const response = await signIn(withPhoto(photo), {
      "Kiosk-Config-Version": "1",
    });
    expect(response.status).toBe(401);
    // Other routes keep the API's own limit.
    const checkIn = await viaCaddy("POST", "/api/kiosk/check-in", {
      body: { appVersion: "1", batteryLevel: null, isCharging: photo },
      headers: kioskHeaders(token),
    });
    expect(checkIn.status).toBe(413);
  });

  test("reads its own body however Express matches its path", async () => {
    limiterNow += 60_000;
    const response = await viaCaddy("POST", "/API/Kiosk/Sign-In/", {
      body: { ...withPhoto(photo), signInKey: newKey() },
      headers: kioskHeaders(token),
    });
    expect(response.status).toBe(201);
  });

  test("stores no second photo for a repeated sign-in key (D76)", async () => {
    const body = { ...withPhoto(photo), signInKey: newKey() };
    const first = KioskSignIn.parse(await (await signIn(body)).json());
    const before = await counts();
    const again = await signIn(body);
    expect(again.status).toBe(201);
    expect(KioskSignIn.parse(await again.json())).toEqual(first);
    expect(await counts()).toEqual(before);

    // Both at once: one visit, one photo.
    const raced = { ...body, signInKey: newKey() };
    const both = await Promise.all([signIn(raced), signIn(raced)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    const after = await counts();
    expect(after.visits).toBe(before.visits + 1);
    expect(after.storedFiles).toBe(before.storedFiles + 1);
    expect(after.files).toBe(before.files + 1);
  });

  test("logs nothing of the photo", async () => {
    logLines.length = 0;
    await signedIn(withPhoto(photo));
    expect(logLines.join("\n")).not.toContain(photo.slice(0, 40));
  });
});
