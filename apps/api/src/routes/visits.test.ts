import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  VisitDetail,
  VisitList,
  VisitSignOut,
} from "@nextreception/contract";
import sharp from "sharp";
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

// Visits in the dashboard (brief 3, F3), through the whole app: signed in
// at the kiosk, then read by staff through Caddy, each seeing what D69
// lets them (visit-access.test.ts tests the rules in full). The north site
// keeps Perth time, so a day's bounds are visibly the site's. Every site,
// person and visitor is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 102_400,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(["wendy@example.org"]),
  superUserEmails: new Set(["sue@example.org"]),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  organisationThemeFile: null,
  signOutUrl: null,
  signOutCookies: null,
  dashboardDir: null,
  filesDir: mkdtempSync(join(tmpdir(), "nextreception-visits-")),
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

// The changes the live updates heard of (brief 5, B1).
const visitEvents = new VisitEvents();
const heard: VisitEvent[] = [];
visitEvents.subscribe((event) => heard.push(event));
const heardFor = (visitId: number) =>
  heard.filter((event) => event.visitId === visitId);

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
const sites = { north: 0, south: 0 };
const people: Record<string, number> = {};
const buttons = { meeting: 0, contractor: 0, south: 0 };
const tokens = { north: "", south: "" };
const kiosks: KioskConfig[] = [];
let limiterNow = 0;
let photo: string;
// Visits signed in at the kiosk in beforeAll, by name.
const visits: Record<"hal" | "contractor" | "south", number> = {
  hal: 0,
  contractor: 0,
  south: 0,
};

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

const as = (email: string, method: string, path: string, body?: unknown) =>
  viaCaddy(method, path, {
    body,
    headers: { "X-User-Email": email, "Sec-Fetch-Site": "same-origin" },
  });
const asAdmin = (method: string, path: string, body?: unknown) =>
  as("admin@example.org", method, path, body);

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
  answers: Record<string, unknown>[],
  token = tokens.north,
): Promise<number> {
  keys += 1;
  limiterNow += 60_000;
  const response = await viaCaddy("POST", "/api/kiosk/sign-in", {
    body: {
      signInKey: `visits-key-${String(keys).padStart(6, "0")}`,
      buttonId,
      answers,
    },
    headers: kioskHeaders(token),
  });
  expect(response.status).toBe(201);
  return KioskSignIn.parse(await response.json()).visitId;
}
const name = (buttonId: number, value: string) => ({
  type: "FULL_NAME",
  fieldId: fieldId(buttonId, "FULL_NAME"),
  value,
});

async function listed(email: string, query: string) {
  const response = await as(email, "GET", `/api/visits?${query}`);
  expect(response.status).toBe(200);
  return VisitList.parse(await response.json());
}
const north = () => `siteId=${String(sites.north)}`;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = async (hrtId: number, locationName: string) =>
    (
      await db.location.create({
        data: {
          hrtId,
          name: locationName,
          state: "WA",
          timezone: "Australia/Perth",
          isActive: true,
          syncedAt,
        },
      })
    ).id;
  const northLocation = await location(1, "Example North");
  const southLocation = await location(2, "Example South");
  const site = async (locationId: number, displayName: string) =>
    (
      await db.site.create({
        data: {
          ...NEW_SITE_DEFAULTS,
          locationId,
          displayName,
          timezone: "Australia/Perth",
        },
      })
    ).id;
  sites.north = await site(northLocation, "Example North");
  sites.south = await site(southLocation, "Example South");

  const departmentId = (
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
  let hrtId = 100;
  for (const [firstName, locationId] of [
    ["Wendy", northLocation],
    ["Sue", southLocation],
    ["Rita", northLocation],
    ["Hal", southLocation],
    ["Sam", southLocation],
    ["Nora", northLocation],
  ] as const) {
    hrtId += 1;
    people[firstName.toLowerCase()] = (
      await db.person.create({
        data: {
          hrtId,
          firstName,
          lastName: "Example",
          legalFirstName: firstName,
          legalLastName: "Example",
          title: "Staff",
          departmentId,
          locationId,
          isActive: true,
          derivedEmail: `${firstName.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  }

  const api = apiRoutes({
    branding: { name: "Example Org", logo: null },
    db,
    filesDir: config.filesDir,
    hrtSync: noSync,
    visitEvents,
  });
  const kiosk = kioskRoutes({
    branding: { name: "Example Org", logo: null },
    db,
    filesDir: config.filesDir,
    limiter: new RateLimiter(logger, () => limiterNow),
    pairingGuard: createPairingGuard({ logger }),
  });
  server = createApp(config, { logger, api, kiosk }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  buttons.meeting = await addButton(sites.north, {
    type: "CHECK_IN",
    internalName: "Meetings",
    label: "Here for a meeting",
    hostScope: "PEOPLE",
    fields: [
      question("FULL_NAME", "Your full name", true),
      question("COMPANY", "Your company"),
      question("HOST", "Who are you here to see?", true),
      question("YES_NO", "Have you been inducted?"),
      question("PHOTO", "Your photo"),
    ],
  });
  buttons.contractor = await addButton(sites.north, {
    type: "NOTIFY",
    internalName: "Contractors",
    label: "Contractor",
    fields: [question("FULL_NAME", "Your full name", true)],
    recipients: [
      { kind: "PERSON", personId: people.rita ?? 0, role: "RECIPIENT" },
    ],
  });
  buttons.south = await addButton(sites.south, {
    type: "NOTIFY",
    internalName: "South visitors",
    label: "Visiting",
    fields: [question("FULL_NAME", "Your full name", true)],
    recipients: [
      { kind: "PERSON", personId: people.sam ?? 0, role: "RECIPIENT" },
    ],
  });
  for (const siteId of [sites.north, sites.south]) {
    expect(
      (await asAdmin("POST", `/api/sites/${String(siteId)}/publish`)).status,
    ).toBe(200);
  }
  tokens.north = await pairedDevice(sites.north, "Front desk");
  tokens.south = await pairedDevice(sites.south, "South desk");
  for (const token of [tokens.north, tokens.south]) {
    const response = await viaCaddy("GET", "/api/kiosk/config", {
      headers: kioskHeaders(token),
    });
    kiosks.push(KioskConfig.parse(await response.json()));
  }

  photo = (
    await sharp({
      create: { width: 40, height: 30, channels: 3, background: "#4080c0" },
    })
      .jpeg()
      .toBuffer()
  ).toString("base64");
  visits.contractor = await signedIn(buttons.contractor, [
    name(buttons.contractor, "Jordan Contractor"),
  ]);
  visits.hal = await signedIn(buttons.meeting, [
    name(buttons.meeting, "Sam Visitor"),
    {
      type: "PHOTO",
      fieldId: fieldId(buttons.meeting, "PHOTO"),
      photo: { kind: "TAKEN", jpeg: photo },
    },
    {
      type: "YES_NO",
      fieldId: fieldId(buttons.meeting, "YES_NO"),
      value: true,
    },
    {
      type: "COMPANY",
      fieldId: fieldId(buttons.meeting, "COMPANY"),
      value: "Example Pty Ltd",
    },
    {
      type: "HOST",
      fieldId: fieldId(buttons.meeting, "HOST"),
      host: { kind: "PERSON", personId: people.hal },
    },
  ]);
  visits.south = await signedIn(
    buttons.south,
    [name(buttons.south, "Riley South")],
    tokens.south,
  );
});
afterAll(async () => {
  server.close();
  await testDb.close();
  rmSync(config.filesDir, { recursive: true, force: true });
});

describe("GET /api/visits", () => {
  test("gives today's visits at the site, newest first, with the site's zone", async () => {
    const response = await asAdmin("GET", `/api/visits?${north()}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const list = VisitList.parse(await response.json());
    expect(list.site).toEqual({
      id: sites.north,
      displayName: "Example North",
      timezone: "Australia/Perth",
    });
    expect(list.date).toBe(
      Temporal.Now.plainDateISO("Australia/Perth").toString(),
    );
    expect(list.visits.map((v) => v.id)).toEqual([
      visits.hal,
      visits.contractor,
    ]);
    const hal = await db.visit.findUniqueOrThrow({ where: { id: visits.hal } });
    expect(list.visits[0]).toEqual({
      id: visits.hal,
      siteId: sites.north,
      visitorName: "Sam Visitor",
      visitorCompany: "Example Pty Ltd",
      buttonName: "Meetings",
      buttonLabel: "Here for a meeting",
      buttonType: "CHECK_IN",
      hostName: "Hal Example",
      courierName: null,
      status: "SIGNED_IN",
      signedInAt: hal.signedInAt.toISOString(),
      expectedOutAt: hal.expectedOutAt?.toISOString(),
      signedOutAt: null,
      signOutMethod: null,
      signedOutBy: null,
      claimedByName: null,
      claimedAt: null,
      // The kiosk emailed the host.
      anyoneTold: true,
      hasPhoto: true,
      canAct: true,
    });
  });

  test("runs the day by the zone published, not one saved since", async () => {
    await db.site.update({
      where: { id: sites.north },
      data: { timezone: "Pacific/Kiritimati" },
    });
    try {
      const response = await asAdmin("GET", `/api/visits?${north()}`);
      const list = VisitList.parse(await response.json());
      expect(list.site.timezone).toBe("Australia/Perth");
      expect(list.date).toBe(
        Temporal.Now.plainDateISO("Australia/Perth").toString(),
      );
    } finally {
      await db.site.update({
        where: { id: sites.north },
        data: { timezone: "Australia/Perth" },
      });
    }
  });

  test("lists everyone on site that day in the site's time: signed in then, or still there from before", async () => {
    const { id: deviceId } = await db.device.findFirstOrThrow({
      where: { siteId: sites.north },
    });
    let key = 0;
    const visit = async (
      visitorName: string,
      signedInAt: string,
      signedOutAt: string | null = null,
    ) => {
      key += 1;
      return (
        await db.visit.create({
          data: {
            siteId: sites.north,
            buttonName: "Contractors",
            buttonLabel: "Contractor",
            buttonType: "NOTIFY",
            visitorName,
            status: signedOutAt === null ? "SIGNED_IN" : "SIGNED_OUT",
            signedInAt: new Date(signedInAt),
            signedOutAt: signedOutAt === null ? null : new Date(signedOutAt),
            signOutMethod: signedOutAt === null ? null : "KIOSK",
            signInDeviceId: deviceId,
            signInKey: `day-bounds-${String(key).padStart(4, "0")}`,
            deleteAfter: new Date("2027-12-01T00:00:00Z"),
          },
        })
      ).id;
    };
    // 30 November in Perth (UTC+8) runs from 29 Nov 16:00 to 30 Nov 16:00 UTC.
    const lastMinute = await visit("Last Minute", "2026-11-30T15:59:00Z");
    const firstThing = await visit("First Thing", "2026-11-29T16:00:00Z");
    await visit("Next Day", "2026-11-30T16:00:00Z", "2026-11-30T17:00:00Z");
    await visit("Day Before", "2026-11-29T01:00:00Z", "2026-11-29T09:00:00Z");
    const overnight = await visit(
      "Over Night",
      "2026-11-29T01:00:00Z",
      "2026-11-30T01:00:00Z",
    );
    const stillHere = await visit("Still Here", "2026-11-27T01:00:00Z");

    const day = await listed("admin@example.org", `${north()}&date=2026-11-30`);
    expect(day.date).toBe("2026-11-30");
    expect(day.visits.map((v) => v.id)).toEqual([
      lastMinute,
      firstThing,
      overnight,
      stillHere,
    ]);
    const onSite = await listed(
      "admin@example.org",
      `${north()}&date=2026-11-30&status=SIGNED_IN`,
    );
    expect(onSite.visits.map((v) => v.id)).toEqual([
      lastMinute,
      firstThing,
      stillHere,
    ]);
    expect(
      (await listed("admin@example.org", `${north()}&date=2026-11-01`)).visits,
    ).toEqual([]);
  });

  test("says whether anyone was told of each arrival", async () => {
    const { id: deviceId } = await db.device.findFirstOrThrow({
      where: { siteId: sites.north },
    });
    // Signed in without the kiosk's routing, so nobody was told.
    const untold = await db.visit.create({
      data: {
        siteId: sites.north,
        buttonName: "Contractors",
        buttonLabel: "Contractor",
        buttonType: "NOTIFY",
        visitorName: "Nobody Told",
        status: "SIGNED_IN",
        signedInAt: new Date(),
        signInDeviceId: deviceId,
        signInKey: "nobody-told",
        deleteAfter: new Date("2027-12-01T00:00:00Z"),
      },
    });
    try {
      const told = Object.fromEntries(
        (await listed("admin@example.org", north())).visits.map((v) => [
          v.id,
          v.anyoneTold,
        ]),
      );
      // The kiosk emailed the host.
      expect(told[visits.hal]).toBe(true);
      expect(told[untold.id]).toBe(false);
    } finally {
      await db.visit.delete({ where: { id: untold.id } });
    }
  });

  test("gives each person what D69 lets them see, saying which they can act on", async () => {
    const today = async (email: string) =>
      (await listed(email, north())).visits
        .filter((v) => v.id === visits.hal || v.id === visits.contractor)
        .map((v) => [v.visitorName, v.canAct]);
    // A warden at the north site: everything there.
    expect(await today("wendy@example.org")).toEqual([
      ["Sam Visitor", true],
      ["Jordan Contractor", true],
    ]);
    // A recipient at the site: everything, acting on their own.
    expect(await today("rita@example.org")).toEqual([
      ["Sam Visitor", false],
      ["Jordan Contractor", true],
    ]);
    // The host, based at the other site: their visit only.
    expect(await today("hal@example.org")).toEqual([["Sam Visitor", true]]);
    // A super user at the other site, and someone nothing names: nothing.
    expect(await today("sue@example.org")).toEqual([]);
    expect(await today("nora@example.org")).toEqual([]);
    expect(
      (
        await listed("sue@example.org", `siteId=${String(sites.south)}`)
      ).visits.map((v) => [v.visitorName, v.canAct]),
    ).toEqual([["Riley South", true]]);
  });

  test("refuses a query that isn't valid, and a site that doesn't exist", async () => {
    for (const [query, path] of [
      ["", "siteId"],
      [`${north()}&date=2026-02-30`, "date"],
      [`${north()}&date=tomorrow`, "date"],
      [`${north()}&status=GONE`, "status"],
      [`${north()}&extra=1`, ""],
    ] as const) {
      const response = await asAdmin("GET", `/api/visits?${query}`);
      expect(response.status).toBe(400);
      if (path !== "") {
        expect(
          ErrorResponse.parse(await response.json()).error.details?.map(
            (d) => d.path,
          ),
        ).toEqual([path]);
      }
    }
    expect((await asAdmin("GET", "/api/visits?siteId=999999")).status).toBe(
      404,
    );
  });
});

describe("GET /api/visits/{id}", () => {
  test("gives the visit with its answers in the order asked, and the iPad it came from", async () => {
    const response = await as(
      "hal@example.org",
      "GET",
      `/api/visits/${String(visits.hal)}`,
    );
    expect(response.status).toBe(200);
    const visit = VisitDetail.parse(await response.json());
    expect(visit).toMatchObject({
      id: visits.hal,
      visitorName: "Sam Visitor",
      deviceName: "Front desk",
      hasPhoto: true,
      canAct: true,
    });
    // Signed in: a window can be set, up to a time later than now.
    expect(new Date(visit.latestLeave ?? 0).getTime()).toBeGreaterThan(
      Date.now(),
    );
    expect(visit.answers).toEqual([
      {
        position: 0,
        fieldType: "FULL_NAME",
        title: "Your full name",
        value: "Sam Visitor",
      },
      {
        position: 1,
        fieldType: "COMPANY",
        title: "Your company",
        value: "Example Pty Ltd",
      },
      {
        position: 2,
        fieldType: "HOST",
        title: "Who are you here to see?",
        value: "Hal Example",
      },
      {
        position: 3,
        fieldType: "YES_NO",
        title: "Have you been inducted?",
        value: "yes",
      },
    ]);
  });

  test("is a 404 for a visit the caller may not see, as for one that doesn't exist", async () => {
    for (const [email, id] of [
      ["nora@example.org", visits.hal],
      ["hal@example.org", visits.contractor],
      ["wendy@example.org", visits.south],
      ["admin@example.org", 999_999],
      ["admin@example.org", "abc"],
    ] as const) {
      const response = await as(email, "GET", `/api/visits/${String(id)}`);
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.message).toBe(
        "There's no visit with that id.",
      );
    }
  });

  test("says who was told, how each was chosen and whether their email went, to anyone who may see it", async () => {
    const { id: deviceId } = await db.device.findFirstOrThrow({
      where: { siteId: sites.north },
    });
    const visit = await db.visit.create({
      data: {
        siteId: sites.north,
        buttonName: "Contractors",
        buttonLabel: "Contractor",
        buttonType: "NOTIFY",
        visitorName: "Told Visitor",
        status: "SIGNED_IN",
        signedInAt: new Date(),
        signInDeviceId: deviceId,
        signInKey: "told-visitor",
        deleteAfter: new Date("2027-12-01T00:00:00Z"),
      },
    });
    const told = (
      personId: number | null,
      toEmail: string,
      status: "QUEUED" | "SENDING" | "SENT" | "FAILED",
      routeNote: string | null = null,
    ) =>
      db.notification.create({
        data: {
          kind: "ARRIVAL",
          visitId: visit.id,
          personId,
          toEmail,
          status,
          routeNote,
        },
      });
    try {
      await told(people.rita ?? 0, "rita@example.org", "SENT");
      await told(
        people.nora ?? 0,
        "nora@example.org",
        "QUEUED",
        "Wendy Example away, so their backup",
      );
      await told(people.wendy ?? 0, "wendy@example.org", "SENDING");
      await told(null, "desk@example.org", "FAILED");
      // Not an arrival: not who was told of it.
      await db.notification.create({
        data: {
          kind: "HANDLED_BY_OTHER",
          visitId: visit.id,
          personId: people.sam ?? 0,
          toEmail: "sam@example.org",
        },
      });

      // Rita receives at the site, so may see it without being told.
      for (const email of ["admin@example.org", "rita@example.org"]) {
        const response = await as(
          email,
          "GET",
          `/api/visits/${String(visit.id)}`,
        );
        expect(VisitDetail.parse(await response.json()).told).toEqual([
          { name: "Rita Example", routeNote: null, email: "SENT" },
          {
            name: "Nora Example",
            routeNote: "Wendy Example away, so their backup",
            email: "SENDING",
          },
          { name: "Wendy Example", routeNote: null, email: "SENDING" },
          { name: "desk@example.org", routeNote: null, email: "FAILED" },
        ]);
      }
    } finally {
      await db.notification.deleteMany({ where: { visitId: visit.id } });
      await db.visit.delete({ where: { id: visit.id } });
    }
  });
});

describe("GET /api/visits/{id}/photo", () => {
  test("gives the stored photo to anyone who may see the visit, never cached", async () => {
    const { photoFileId } = await db.visit.findUniqueOrThrow({
      where: { id: visits.hal },
    });
    const stored = await db.storedFile.findUniqueOrThrow({
      where: { id: photoFileId ?? 0 },
    });
    // A recipient at the site sees it, though they can't act on the visit.
    for (const email of ["hal@example.org", "rita@example.org"]) {
      const response = await as(
        email,
        "GET",
        `/api/visits/${String(visits.hal)}/photo`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/jpeg");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        readFileSync(join(config.filesDir, stored.path)),
      );
    }
    const hidden = await as(
      "nora@example.org",
      "GET",
      `/api/visits/${String(visits.hal)}/photo`,
    );
    expect(hidden.status).toBe(404);
  });

  test("is a 404 when the visit has no photo, or it has expired", async () => {
    const none = await asAdmin(
      "GET",
      `/api/visits/${String(visits.contractor)}/photo`,
    );
    expect(none.status).toBe(404);
    expect(ErrorResponse.parse(await none.json()).error.message).toBe(
      "This visit has no photo.",
    );

    const { photoFileId } = await db.visit.findUniqueOrThrow({
      where: { id: visits.hal },
    });
    await db.storedFile.update({
      where: { id: photoFileId ?? 0 },
      data: { deleteAfter: new Date(Date.now() - 1000) },
    });
    expect(
      (await asAdmin("GET", `/api/visits/${String(visits.hal)}/photo`)).status,
    ).toBe(404);
    const visit = VisitDetail.parse(
      await (await asAdmin("GET", `/api/visits/${String(visits.hal)}`)).json(),
    );
    expect(visit.hasPhoto).toBe(false);
  });
});

describe("POST /api/visits/{id}/sign-out", () => {
  // A new visit to Hal at the north site, still signed in.
  const meeting = () =>
    signedIn(buttons.meeting, [
      name(buttons.meeting, "Casey Leaving"),
      {
        type: "HOST",
        fieldId: fieldId(buttons.meeting, "HOST"),
        host: { kind: "PERSON", personId: people.hal },
      },
    ]);
  const signOut = (email: string, id: number) =>
    as(email, "POST", `/api/visits/${String(id)}/sign-out`);
  const signOutEvents = (id: number) =>
    db.auditEvent.findMany({
      where: { action: "visit.signed_out", entityId: String(id) },
    });

  test("signs the visit out, recording who did it and an audit event with nothing the visitor typed", async () => {
    const id = await meeting();
    const before = Date.now();
    const response = await signOut("hal@example.org", id);
    expect(response.status).toBe(200);
    const answer = VisitSignOut.parse(await response.json());
    expect(answer.alreadySignedOut).toBe(false);
    expect(answer.visit).toMatchObject({
      id,
      status: "SIGNED_OUT",
      signOutMethod: "DASHBOARD",
      signedOutBy: "hal@example.org",
      canAct: true,
      // Nothing to set once they've gone.
      latestLeave: null,
    });
    expect(
      new Date(answer.visit.signedOutAt ?? 0).getTime(),
    ).toBeGreaterThanOrEqual(before - 1000);

    const events = await signOutEvents(id);
    expect(events).toMatchObject([
      {
        actor: "hal@example.org",
        entity: "Visit",
        summary: `Visit ${String(id)} signed out from the dashboard`,
        details: { siteId: sites.north },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("Casey");
    // No longer on site.
    expect(
      (
        await listed("admin@example.org", `${north()}&status=SIGNED_IN`)
      ).visits.map((v) => v.id),
    ).not.toContain(id);
  });

  test("twice is harmless: the second time changes nothing, records nothing, and says so", async () => {
    const id = await meeting();
    await signOut("wendy@example.org", id);
    const first = await db.visit.findUniqueOrThrow({ where: { id } });
    const again = await signOut("admin@example.org", id);
    expect(again.status).toBe(200);
    const answer = VisitSignOut.parse(await again.json());
    expect(answer.alreadySignedOut).toBe(true);
    expect(answer.visit.signedOutBy).toBe("wendy@example.org");
    expect(await db.visit.findUniqueOrThrow({ where: { id } })).toEqual(first);
    expect(await signOutEvents(id)).toHaveLength(1);
    expect(heardFor(id)).toEqual([
      { visitId: id, siteId: first.siteId, change: "SIGNED_OUT" },
    ]);

    // Two at once: one signs out, the other is told it's done.
    const raced = await meeting();
    const both = await Promise.all([
      signOut("admin@example.org", raced),
      signOut("hal@example.org", raced),
    ]);
    const answers = await Promise.all(
      both.map(async (r) => VisitSignOut.parse(await r.json())),
    );
    expect(answers.map((a) => a.alreadySignedOut).sort()).toEqual([
      false,
      true,
    ]);
    expect(await signOutEvents(raced)).toHaveLength(1);
    expect(heardFor(raced)).toHaveLength(1);
  });

  test("refuses a delivery, which was never signed in, and lists it as delivered (D82)", async () => {
    const { id: deviceId } = await db.device.findFirstOrThrow({
      where: { siteId: sites.north },
    });
    const { id } = await db.visit.create({
      data: {
        siteId: sites.north,
        buttonName: "Deliveries",
        buttonLabel: "Delivery",
        buttonType: "DELIVERY",
        visitorName: "Drew Driver",
        courierName: "Parcel Co",
        status: "DELIVERED",
        signedInAt: new Date(),
        signInDeviceId: deviceId,
        signInKey: "dashboard-delivery-0001",
        deleteAfter: new Date("2027-12-01T00:00:00Z"),
      },
    });
    const before = await db.visit.findUniqueOrThrow({ where: { id } });
    const response = await signOut("admin@example.org", id);
    expect(response.status).toBe(409);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual([
      { path: "id", rule: "delivery_not_signed_in" },
    ]);
    expect(await db.visit.findUniqueOrThrow({ where: { id } })).toEqual(before);
    expect(await signOutEvents(id)).toEqual([]);

    const delivered = await listed(
      "admin@example.org",
      `${north()}&status=DELIVERED`,
    );
    expect(delivered.visits.map((v) => [v.id, v.status])).toEqual([
      [id, "DELIVERED"],
    ]);
    expect(
      (
        await listed("admin@example.org", `${north()}&status=SIGNED_IN`)
      ).visits.map((v) => v.id),
    ).not.toContain(id);
  });

  test("is refused to someone who may only see the visit (403), or not even that (404), changing nothing", async () => {
    const id = await meeting();
    // A recipient at the site: sees it, can't act on it.
    const seeOnly = await signOut("rita@example.org", id);
    expect(seeOnly.status).toBe(403);
    for (const email of ["nora@example.org", "sue@example.org"]) {
      expect((await signOut(email, id)).status).toBe(404);
    }
    expect((await signOut("admin@example.org", 999_999)).status).toBe(404);
    // A change from another site's page is refused before anything else.
    const crossSite = await viaCaddy(
      "POST",
      `/api/visits/${String(id)}/sign-out`,
      {
        headers: {
          "X-User-Email": "admin@example.org",
          "Sec-Fetch-Site": "cross-site",
        },
      },
    );
    expect(crossSite.status).toBe(403);
    expect((await db.visit.findUniqueOrThrow({ where: { id } })).status).toBe(
      "SIGNED_IN",
    );
    expect(await signOutEvents(id)).toEqual([]);
    expect(heardFor(id)).toEqual([]);
  });
});
