import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ErrorResponse,
  PEOPLE_SEARCH,
  PeopleSearchResult,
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

// The people search (brief 2, D5) through the whole app, as a browser
// reaches it through Caddy. Every name here is invented, and each test
// uses a surname of its own, as they share one database.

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

async function addLocation(name: string) {
  return db.location.create({
    data: {
      hrtId: hrtId(),
      name,
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
}

async function addSite(locationId: number) {
  return db.site.create({
    data: {
      locationId,
      displayName: "Example North",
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

let workshopId: number;
let elsewhereId: number;
beforeAll(async () => {
  const department = await db.department.create({
    data: {
      hrtId: hrtId(),
      name: "Workshop",
      level: 0,
      isActive: true,
      syncedAt,
    },
  });
  workshopId = department.id;
  elsewhereId = (await addLocation("Example South")).id;
});

async function addPerson(
  firstName: string,
  lastName: string,
  {
    locationId = elsewhereId,
    isActive = true,
    legalFirstName = firstName,
    legalLastName = lastName,
  } = {},
) {
  return db.person.create({
    data: {
      hrtId: hrtId(),
      firstName,
      lastName,
      legalFirstName,
      legalLastName,
      title: "Technician",
      departmentId: workshopId,
      locationId,
      mobile: "0400000000",
      isActive,
      derivedEmail: `${firstName.toLowerCase()}.example@example.org`,
      syncedAt,
    },
  });
}

const search = (
  params: Record<string, string>,
  { email = "admin@example.org" }: { email?: string } = {},
) =>
  fetch(`${base}/api/people?${new URLSearchParams(params).toString()}`, {
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
    },
  });
async function found(params: Record<string, string>) {
  const response = await search(params);
  expect(response.status).toBe(200);
  return PeopleSearchResult.parse(await response.json());
}
const names = async (params: Record<string, string>) =>
  (await found(params)).people.map((p) => p.name);
const errorOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error;

describe("GET /api/people", () => {
  test("gives names, department, location and whether active, nothing more", async () => {
    const person = await addPerson("Robin", "Quillfeather");
    const response = await search({ query: "quillfeather" });
    const body: unknown = await response.json();
    expect(body).toEqual({
      people: [
        {
          id: person.id,
          name: "Robin Quillfeather",
          departmentName: "Workshop",
          locationName: "Example South",
          isActive: true,
        },
      ],
      more: false,
    });
  });

  test("matches every word, anywhere in a preferred or legal name", async () => {
    await addPerson("Kit", "Ashgrove", {
      legalFirstName: "Christopher",
      legalLastName: "Ashgrove",
    });
    await addPerson("Kitty", "Ashgrove");
    await addPerson("Kit", "Bellweather");
    expect(await names({ query: "ashgrove" })).toEqual([
      "Kit Ashgrove",
      "Kitty Ashgrove",
    ]);
    expect(await names({ query: "  kit   ashgrove " })).toEqual([
      "Kit Ashgrove",
      "Kitty Ashgrove",
    ]);
    expect(await names({ query: "christopher" })).toEqual(["Kit Ashgrove"]);
    expect(await names({ query: "ASHG ristop" })).toEqual(["Kit Ashgrove"]);
    expect(await names({ query: "kit nobody" })).toEqual([]);
  });

  test("ignores case, accents and punctuation", async () => {
    await addPerson("Zo\u00EB", "O'Drennan");
    await addPerson("Ren\u00E9e", "Holt-Marrow");
    expect(await names({ query: "zoe odrennan" })).toEqual([
      "Zo\u00EB O'Drennan",
    ]);
    expect(await names({ query: "ZO\u00CB o\u2019drennan" })).toEqual([
      "Zo\u00EB O'Drennan",
    ]);
    expect(await names({ query: "renee marrow" })).toEqual([
      "Ren\u00E9e Holt-Marrow",
    ]);
    expect(await names({ query: "holtmarrow" })).toEqual([
      "Ren\u00E9e Holt-Marrow",
    ]);
  });

  test("puts active people first and inactive ones last, marked, the site's own first in each (D49)", async () => {
    const north = await addLocation("Example North");
    const site = await addSite(north.id);
    await addPerson("Ari", "Penhallow", { isActive: false });
    await addPerson("Bo", "Penhallow");
    await addPerson("Cy", "Penhallow", { locationId: north.id });
    await addPerson("Di", "Penhallow", {
      locationId: north.id,
      isActive: false,
    });
    await addPerson("Ed", "Penhallow", { locationId: north.id });

    const atSite = await found({
      query: "penhallow",
      siteId: String(site.id),
    });
    expect(atSite.people.map((p) => [p.name, p.isActive])).toEqual([
      ["Cy Penhallow", true],
      ["Ed Penhallow", true],
      ["Bo Penhallow", true],
      ["Di Penhallow", false],
      ["Ari Penhallow", false],
    ]);
    expect(await names({ query: "penhallow" })).toEqual([
      "Bo Penhallow",
      "Cy Penhallow",
      "Ed Penhallow",
      "Ari Penhallow",
      "Di Penhallow",
    ]);
  });

  test(`gives at most ${String(PEOPLE_SEARCH.results)}, saying when there are more`, async () => {
    for (let i = 0; i <= PEOPLE_SEARCH.results; i += 1) {
      await addPerson(`Person${String(i).padStart(2, "0")}`, "Wrenfield");
    }
    const all = await found({ query: "wrenfield" });
    expect(all.people).toHaveLength(PEOPLE_SEARCH.results);
    expect(all.more).toBe(true);
    const fewer = await found({ query: "wrenfield person0" });
    expect(fewer.people).toHaveLength(10);
    expect(fewer.more).toBe(false);
  });

  test("refuses a search without text, or with too much", async () => {
    const searches: Record<string, string>[] = [
      {},
      { query: "" },
      { query: "   " },
      { query: "a".repeat(PEOPLE_SEARCH.queryMax + 1) },
    ];
    for (const params of searches) {
      const response = await search(params);
      expect(response.status).toBe(400);
      expect((await errorOf(response)).details?.[0]?.path).toBe("query");
    }
  });

  test("refuses a site that isn't one, and anything else it doesn't take", async () => {
    for (const [params, rule] of [
      [{ query: "a", siteId: "999999" }, "site_not_found"],
      [{ query: "a", siteId: "2147483648" }, "site_not_found"],
      [{ query: "a", siteId: "north" }, "wrong_type"],
      [{ query: "a", siteId: "0" }, "too_small"],
      [{ query: "a", page: "2" }, "unknown_field"],
    ] as const) {
      const response = await search(params);
      expect(response.status).toBe(400);
      expect((await errorOf(response)).details?.[0]?.rule).toBe(rule);
    }
    const twice = await fetch(`${base}/api/people?query=a&query=b`, {
      headers: {
        "X-Proxy-Secret": config.proxySecret,
        "X-User-Email": "admin@example.org",
      },
    });
    expect(twice.status).toBe(400);
  });

  test("refuses a staff member who isn't an admin", async () => {
    const response = await search(
      { query: "a" },
      { email: "staff@example.org" },
    );
    expect(response.status).toBe(403);
  });
});
