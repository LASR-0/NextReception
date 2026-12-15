import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Button,
  DevicePairingCode,
  ErrorResponse,
  KioskHostSearch,
  KioskPairing,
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
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";
import { kioskRoutes } from "./kiosk.js";

// The kiosk's host search (brief 3, D2; D78), through the whole app, as an
// iPad reaches it through Caddy. Every site, person and department is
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

// Every line logged, to check nothing searched for reaches one.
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
// The rate limiter's clock: tests that search a lot move it on.
let limiterNow = 0;
const sites = { north: 0, south: 0 };
const departments = { service: 0, workshop: 0, hidden: 0, gone: 0 };
const people = { zoe: 0, sam: 0, robin: 0, kim: 0, jo: 0 };
const buttons = { both: 0, people: 0, departments: 0, notify: 0 };
const tokens = { north: "", south: "" };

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

const search = (
  query: unknown,
  buttonId = buttons.both,
  token = tokens.north,
  headers: Record<string, string> = { "Kiosk-Config-Version": "1" },
) =>
  viaCaddy("POST", "/api/kiosk/hosts/search", {
    body: { buttonId, query },
    headers: { Authorization: `Bearer ${token}`, ...headers },
  });

async function found(query: string, buttonId = buttons.both) {
  const response = await search(query, buttonId);
  expect(response.status).toBe(200);
  return KioskHostSearch.parse(await response.json());
}

const question = (
  type: SaveButtonRequest["fields"][number]["type"],
  title: string,
): SaveButtonRequest["fields"][number] => ({
  type,
  title,
  placeholder: null,
  required: true,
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

async function pairedDevice(siteId: number): Promise<string> {
  const added = await asAdmin("POST", "/api/devices", {
    siteId,
    name: "Front desk",
  });
  const { pairingCode } = DevicePairingCode.parse(await added.json());
  const paired = await viaCaddy("POST", "/api/kiosk/pair", {
    body: { code: pairingCode },
  });
  return KioskPairing.parse(await paired.json()).token;
}

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = async (hrtId: number, name: string) =>
    (
      await db.location.create({
        data: {
          hrtId,
          name,
          state: "QLD",
          timezone: "Australia/Brisbane",
          isActive: true,
          syncedAt,
        },
      })
    ).id;
  const north = await location(1, "Example North");
  const south = await location(2, "Example South");
  // A location with no site.
  const yard = await location(3, "Example Yard");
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
  sites.north = await site(north, "North Office");
  sites.south = await site(south, "South Office");

  const department = async (hrtId: number, name: string, isActive = true) =>
    (
      await db.department.create({
        data: { hrtId, name, level: 0, isActive, syncedAt },
      })
    ).id;
  departments.service = await department(10, "Service");
  departments.workshop = await department(11, "Workshop");
  departments.hidden = await department(12, "Service Spares");
  departments.gone = await department(13, "Service History", false);

  let hrtId = 100;
  const person = async (
    firstName: string,
    lastName: string,
    {
      departmentId = departments.service,
      locationId = north,
      title = "Service Coordinator",
      legal = [firstName, lastName],
      isActive = true,
    }: {
      departmentId?: number;
      locationId?: number;
      title?: string;
      legal?: [string, string];
      isActive?: boolean;
    } = {},
  ) => {
    hrtId += 1;
    return (
      await db.person.create({
        data: {
          hrtId,
          firstName,
          lastName,
          legalFirstName: legal[0],
          legalLastName: legal[1],
          title,
          departmentId,
          locationId,
          isActive,
          mobile: "0400 000 000",
          derivedEmail: `person${String(hrtId)}@example.org`,
          syncedAt,
        },
      })
    ).id;
  };
  people.zoe = await person("Zoë", "Ward");
  people.sam = await person("Sam", "Sewell", {
    legal: ["Samuel", "Sewell"],
    title: "",
  });
  people.robin = await person("Robin", "Sewell", {
    departmentId: departments.workshop,
    locationId: south,
    title: "Purchasing Officer",
  });
  people.kim = await person("Kim", "Sewell", {
    departmentId: departments.workshop,
    locationId: yard,
  });
  people.jo = await person("Jo", "Sewell", { isActive: false });
  // The kiosk shows only departments with an HRT manager (D84).
  for (const [departmentId, personId] of [
    [departments.service, people.zoe],
    [departments.workshop, people.robin],
    [departments.hidden, people.zoe],
  ] as const) {
    await db.departmentManager.create({
      data: { departmentId, personId, syncedAt },
    });
  }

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

  const checkIn = (hostScope: "BOTH" | "PEOPLE" | "DEPARTMENTS") =>
    addButton(sites.north, {
      type: "CHECK_IN",
      internalName: `Meetings ${hostScope}`,
      label: "Here for a meeting",
      hostScope,
      fields: [
        question("FULL_NAME", "Your full name"),
        question("HOST", "Who are you here to see?"),
      ],
    });
  buttons.both = await checkIn("BOTH");
  buttons.people = await checkIn("PEOPLE");
  buttons.departments = await checkIn("DEPARTMENTS");
  buttons.notify = await addButton(sites.north, {
    type: "NOTIFY",
    internalName: "Contractors",
    label: "Contractor",
    fields: [question("FULL_NAME", "Your full name")],
    recipients: [{ kind: "PERSON", personId: people.zoe, role: "RECIPIENT" }],
  });
  const hidden = await asAdmin(
    "POST",
    `/api/sites/${String(sites.north)}/departments/${String(departments.hidden)}/hide`,
  );
  expect(hidden.status).toBe(200);
  expect(
    (await asAdmin("POST", `/api/sites/${String(sites.north)}/publish`)).status,
  ).toBe(200);
  tokens.north = await pairedDevice(sites.north);
  // The south site is never published.
  tokens.south = await pairedDevice(sites.south);
});

afterAll(async () => {
  server.close();
  await testDb.close();
});

describe("POST /api/kiosk/hosts/search", () => {
  test("finds active people by any part of their name, this site's first, others with where they're based", async () => {
    const { results, more } = await found("sew");
    expect(more).toBe(false);
    // Exactly these fields: never an email or a mobile.
    expect(results).toEqual([
      {
        kind: "PERSON",
        personId: people.sam,
        name: "Sam Sewell",
        title: null,
        departmentName: "Service",
        basedAt: null,
      },
      {
        kind: "PERSON",
        personId: people.kim,
        name: "Kim Sewell",
        title: "Service Coordinator",
        departmentName: "Workshop",
        // A location with no site.
        basedAt: "Example Yard",
      },
      {
        kind: "PERSON",
        personId: people.robin,
        name: "Robin Sewell",
        title: "Purchasing Officer",
        departmentName: "Workshop",
        basedAt: "South Office",
      },
    ]);
    expect(JSON.stringify(results)).not.toMatch(/@|0400/);
  });

  test("ignores case, accents and punctuation, and matches legal names and every word", async () => {
    const ids = async (query: string) =>
      (await found(query)).results.flatMap((r) =>
        r.kind === "PERSON" ? [r.personId] : [],
      );
    expect(await ids("ZOE")).toEqual([people.zoe]);
    expect(await ids("zoë w")).toEqual([people.zoe]);
    expect(await ids("samuel")).toEqual([people.sam]);
    expect(await ids("ro sew")).toEqual([people.robin]);
    expect(await ids("Jo Sewell")).toEqual([]);
  });

  test("lists the departments a visitor can pick after people, never hidden or inactive ones", async () => {
    const { results } = await found("serv");
    expect(results.filter((r) => r.kind === "DEPARTMENT")).toEqual([
      {
        kind: "DEPARTMENT",
        departmentId: departments.service,
        name: "Service",
      },
    ]);
    expect(results.at(-1)?.kind).toBe("DEPARTMENT");
  });

  test("gives only what the button's host scope allows", async () => {
    const kinds = async (buttonId: number) => [
      ...new Set((await found("serv", buttonId)).results.map((r) => r.kind)),
    ];
    // "serv" finds no one by name; "sew" finds no department.
    expect(await kinds(buttons.both)).toEqual(["DEPARTMENT"]);
    expect(await kinds(buttons.people)).toEqual([]);
    expect(await kinds(buttons.departments)).toEqual(["DEPARTMENT"]);
    expect((await found("sew", buttons.departments)).results).toEqual([]);
    expect(
      (await found("sew", buttons.people)).results.map((r) => r.kind),
    ).toEqual(["PERSON", "PERSON", "PERSON"]);
  });

  test("hides job titles while the setting is off", async () => {
    await db.setting.update({
      where: { key: "KIOSK_SHOW_JOB_TITLES" },
      data: { value: "false" },
    });
    try {
      const { results } = await found("robin");
      expect(results).toMatchObject([{ personId: people.robin, title: null }]);
    } finally {
      await db.setting.update({
        where: { key: "KIOSK_SHOW_JOB_TITLES" },
        data: { value: "true" },
      });
    }
  });

  test("gives at most 20, saying there are more", async () => {
    const { id: locationId } = await db.location.findUniqueOrThrow({
      where: { hrtId: 1 },
    });
    await db.person.createMany({
      data: Array.from({ length: 21 }, (_, i) => ({
        hrtId: 1000 + i,
        firstName: "Manny",
        lastName: `Many${String(i).padStart(2, "0")}`,
        legalFirstName: "Manny",
        legalLastName: `Many${String(i).padStart(2, "0")}`,
        title: "Technician",
        departmentId: departments.workshop,
        locationId,
        isActive: true,
        derivedEmail: `many${String(i)}@example.org`,
        syncedAt: new Date(),
      })),
    });
    const { results, more } = await found("manny");
    expect(results).toHaveLength(20);
    expect(more).toBe(true);
    expect((await found("manny many20")).more).toBe(false);
  });

  test("refuses a search under 2 characters, a button that doesn't ask for a host, and no version", async () => {
    const refused = async (response: Response, status = 400) => {
      expect(response.status).toBe(status);
      return ErrorResponse.parse(await response.json()).error.details;
    };
    expect(await refused(await search(" s "))).toMatchObject([
      { path: "query" },
    ]);
    expect(await refused(await search("s".repeat(61)))).toMatchObject([
      { path: "query" },
    ]);
    expect(await refused(await search("sew", buttons.notify))).toEqual([
      { path: "buttonId", rule: "no_host_question" },
    ]);
    expect(await refused(await search("sew", 999_999))).toEqual([
      { path: "buttonId", rule: "button_not_found" },
    ]);
    expect(
      await refused(await search("sew", buttons.both, tokens.north, {})),
    ).toEqual([{ path: "Kiosk-Config-Version", rule: "config_version" }]);
    // An iPad whose site was never published.
    await refused(await search("sew", buttons.both, tokens.south), 404);
    // No token.
    expect(
      (
        await viaCaddy("POST", "/api/kiosk/hosts/search", {
          body: { buttonId: buttons.both, query: "sew" },
        })
      ).status,
    ).toBe(401);
  });

  test("allows 120 searches a minute per iPad (D72), and logs nothing searched for", async () => {
    limiterNow += 10 * 60_000;
    logLines.length = 0;
    const statuses: number[] = [];
    for (let i = 0; i < 121; i += 1) {
      statuses.push((await search("zebedee")).status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(120);
    expect(statuses.at(-1)).toBe(429);
    expect(logLines.join("\n")).not.toContain("zebedee");
    limiterNow += 10 * 60_000;
    // 121 searches one after another: about a second alone, but slower
    // while every test file runs at once.
  }, 20_000);
});

describe("POST /api/sites/:id/hosts/search", () => {
  const preview = (
    siteId: number,
    buttonId: number,
    query: unknown,
    email = "admin@example.org",
  ) =>
    viaCaddy("POST", `/api/sites/${String(siteId)}/hosts/search`, {
      body: { buttonId, query },
      headers: { "X-User-Email": email, "Sec-Fetch-Site": "same-origin" },
    });

  test("searches as the kiosk does, for an admin's Try it", async () => {
    const response = await preview(sites.north, buttons.both, "sewell");
    expect(response.status).toBe(200);
    expect(KioskHostSearch.parse(await response.json())).toEqual(
      await found("sewell"),
    );
  });

  test("searches the setup as it is now, on a site never published", async () => {
    const draft = await addButton(sites.south, {
      type: "CHECK_IN",
      internalName: "Meetings draft",
      label: "Here for a meeting",
      hostScope: "PEOPLE",
      fields: [
        question("FULL_NAME", "Your full name"),
        question("HOST", "Who are you here to see?"),
      ],
    });
    const response = await preview(sites.south, draft, "sewell");
    expect(response.status).toBe(200);
    const { results } = KioskHostSearch.parse(await response.json());
    // South's own person first; North's flagged with where they're based.
    expect(
      results.map((r) => (r.kind === "PERSON" ? [r.name, r.basedAt] : null)),
    ).toEqual([
      ["Robin Sewell", null],
      ["Kim Sewell", "Example Yard"],
      ["Sam Sewell", "North Office"],
    ]);
    // The kiosk's own search reads the published setup, which has none.
    expect((await search("sewell", draft, tokens.south)).status).toBe(404);
  });

  test("is for admins, at a site that exists, with a button that asks for a host", async () => {
    expect(
      (await preview(sites.north, buttons.both, "sew", "someone@example.org"))
        .status,
    ).toBe(403);
    expect((await preview(999_999, buttons.both, "sew")).status).toBe(404);
    const refused = async (response: Response) => {
      expect(response.status).toBe(400);
      return ErrorResponse.parse(await response.json()).error.details;
    };
    expect(
      await refused(await preview(sites.north, buttons.both, "s")),
    ).toMatchObject([{ path: "query" }]);
    expect(
      await refused(await preview(sites.north, buttons.notify, "sew")),
    ).toEqual([{ path: "buttonId", rule: "no_host_question" }]);
    // A button of another site's isn't on this one's kiosk.
    expect(
      await refused(await preview(sites.south, buttons.both, "sew")),
    ).toEqual([{ path: "buttonId", rule: "button_not_found" }]);
  });

  test("logs nothing searched for", async () => {
    logLines.length = 0;
    expect((await preview(sites.north, buttons.both, "zebedee")).status).toBe(
      200,
    );
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join("\n")).not.toContain("zebedee");
  });
});
