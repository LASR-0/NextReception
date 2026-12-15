import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import type { HostLinkAction } from "../generated/prisma/enums.js";
import { hashLinkToken, newLinkToken } from "../host-links.js";
import { LINK_PAGE_CSP } from "../link-pages.js";
import { createLogger } from "../logger.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import {
  BAD_LINK_THRESHOLD,
  LINK_LIMIT,
  type OpenLink,
  linkRoutes,
} from "./links.js";

// The pages host links open (brief 4, D2), through the whole app as Caddy
// passes them on: no one signed in, the proxy secret added. Each action's
// own page and button come with D3, D4, F1 and G1; here a stand-in for
// Claim shows what the router does around them. Every person, place and
// visit is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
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

const NOW = new Date("2026-12-11T00:00:00Z");
const lines: Record<string, unknown>[] = [];
const logger = createLogger({
  level: "info",
  write: (line) => {
    lines.push(JSON.parse(line) as Record<string, unknown>);
  },
});

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let personId = 0;
let notificationId = 0;
let visitId = 0;
let endedVisitId = 0;
let nextClient = 0;
// What the stand-in Claim was asked to do.
let acted: { link: OpenLink; form: Record<string, string> }[] = [];

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = await db.location.create({
    data: {
      hrtId: 1,
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  const siteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: location.id,
        displayName: "Example North",
        timezone: "Australia/Brisbane",
      },
    })
  ).id;
  const deviceId = (
    await db.device.create({ data: { siteId, name: "Front desk" } })
  ).id;
  const department = await db.department.create({
    data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
  });
  personId = (
    await db.person.create({
      data: {
        hrtId: 100,
        firstName: "Sam",
        lastName: "Example",
        legalFirstName: "Sam",
        legalLastName: "Example",
        title: "Staff",
        departmentId: department.id,
        locationId: location.id,
        isActive: true,
        derivedEmail: "sam.example@example.org",
        syncedAt,
      },
    })
  ).id;
  const visit = (key: string, status: "SIGNED_IN" | "SIGNED_OUT") =>
    db.visit.create({
      data: {
        siteId,
        buttonName: "Visitors",
        buttonLabel: "Visiting",
        buttonType: "CHECK_IN",
        visitorName: "Alex Sample",
        status,
        signedInAt: new Date("2026-12-10T23:00:00Z"),
        signInDeviceId: deviceId,
        signInKey: key,
        deleteAfter: new Date("2027-12-11T00:00:00Z"),
      },
    });
  visitId = (await visit("key-1", "SIGNED_IN")).id;
  endedVisitId = (await visit("key-2", "SIGNED_OUT")).id;
  notificationId = (
    await db.notification.create({
      data: {
        kind: "ARRIVAL",
        visitId,
        personId,
        toEmail: "sam.example@example.org",
      },
    })
  ).id;

  const links = linkRoutes({
    db,
    organisationName: "Example Org",
    logger,
    now: () => NOW,
    actions: {
      CLAIM: {
        page: () =>
          Promise.resolve({
            title: "Claim Alex Sample?",
            paragraphs: ["They signed in at 9:00 am AEST."],
            form: { submit: "Claim this visitor" },
          }),
        act: (link, form) => {
          acted.push({ link, form });
          return Promise.resolve({ title: "You've claimed Alex Sample" });
        },
      },
    },
  });
  server = createApp(config, { logger, links }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
});
beforeEach(() => {
  acted = [];
});

// A link as the arrival email makes it; its token.
async function linkFor({
  action = "CLAIM",
  expiresAt = new Date(NOW.getTime() + 60_000),
  usedAt = null,
  visit = visitId,
}: {
  action?: HostLinkAction;
  expiresAt?: Date;
  usedAt?: Date | null;
  visit?: number | null;
} = {}): Promise<string> {
  const { token, tokenHash } = newLinkToken();
  await db.hostLink.create({
    data: {
      tokenHash,
      notificationId,
      personId,
      visitId: visit,
      action,
      expiresAt,
      usedAt,
    },
  });
  return token;
}

// A request as Caddy passes it on, each test from its own address so the
// rate limit is its own.
function open(
  token: string,
  init: RequestInit & { client?: string } = {},
): Promise<Response> {
  nextClient += 1;
  const { client = `203.0.113.${String(nextClient)}`, ...rest } = init;
  return fetch(`${base}/links/${token}`, {
    ...rest,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-Forwarded-For": client,
      ...(rest.headers as Record<string, string> | undefined),
    },
  });
}

const post = (token: string, body = "", client?: string) =>
  open(token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    ...(client === undefined ? {} : { client }),
  });

const usedAtOf = async (token: string) =>
  (
    await db.hostLink.findUniqueOrThrow({
      where: { tokenHash: hashLinkToken(token) },
    })
  ).usedAt;

describe("opening a link", () => {
  test("shows its page, with the strict policy, and changes nothing", async () => {
    const token = await linkFor();
    const response = await open(token);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("content-security-policy")).toBe(LINK_PAGE_CSP);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const html = await response.text();
    expect(html).toContain("<h1>Claim Alex Sample?</h1>");
    expect(html).toContain('<form method="post">');
    expect(html).toContain("Example Org");
    expect(acted).toEqual([]);
    expect(await usedAtOf(token)).toBeNull();
  });

  test("its button acts, posting a form back to the same link", async () => {
    const token = await linkFor();
    const response = await post(token, "until=14%3A30");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("You&#39;ve claimed Alex Sample");
    expect(acted).toHaveLength(1);
    expect(acted[0]?.form).toEqual({ until: "14:30" });
    expect(acted[0]?.link).toMatchObject({
      action: "CLAIM",
      personId,
      visitId,
      notificationId,
    });
  });

  test("a button with no fields posts an empty form", async () => {
    const token = await linkFor();
    expect((await post(token)).status).toBe(200);
    expect(acted[0]?.form).toEqual({});
  });
});

describe("a link that can't be used says so and changes nothing", () => {
  const refused = async (
    token: string,
    status: number,
    title: string,
  ): Promise<void> => {
    for (const response of [await open(token), await post(token)]) {
      expect(response.status).toBe(status);
      expect(response.headers.get("content-security-policy")).toBe(
        LINK_PAGE_CSP,
      );
      expect(await response.text()).toContain(title);
    }
    expect(acted).toEqual([]);
  };

  test("unknown, or not a token at all", async () => {
    await refused(newLinkToken().token, 404, "This link doesn&#39;t work");
    await refused("not-a-token", 404, "This link doesn&#39;t work");
  });

  test("expired", async () => {
    await refused(
      await linkFor({ expiresAt: NOW }),
      410,
      "This link has expired",
    );
  });

  test("used", async () => {
    await refused(
      await linkFor({ usedAt: new Date(NOW.getTime() - 1000) }),
      410,
      "This link has already been used",
    );
  });

  test("for a visit that has ended", async () => {
    await refused(
      await linkFor({ visit: endedVisitId }),
      410,
      "This visit has ended",
    );
  });

  test("an action whose page isn't built yet", async () => {
    await refused(
      await linkFor({ action: "MARK_AWAY", visit: null }),
      503,
      "This link can&#39;t be used yet",
    );
  });
});

describe("guarding the links", () => {
  test("only through Caddy", async () => {
    const token = await linkFor();
    const response = await fetch(`${base}/links/${token}`);
    expect(response.status).toBe(403);
  });

  test("rate-limited per client address, as a page", async () => {
    const token = await linkFor();
    const client = "198.51.100.7";
    for (let i = 0; i < LINK_LIMIT.limit; i += 1) {
      expect((await open(token, { client })).status).toBe(200);
    }
    const response = await open(token, { client });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).not.toBeNull();
    expect(await response.text()).toContain("Too many tries");
    // Another address is still let through.
    expect((await open(token)).status).toBe(200);
  });

  test("a burst of unknown or expired links is one alert line", async () => {
    const before = lines.filter((l) => l.alert === "bad_links").length;
    for (let i = 0; i < BAD_LINK_THRESHOLD + 5; i += 1) {
      await open(newLinkToken().token);
    }
    const alerts = lines.filter((l) => l.alert === "bad_links");
    expect(alerts.length - before).toBe(1);
    expect(alerts.at(-1)).toMatchObject({ level: "warn" });
  });

  test("logs no token: the path is masked, and the client's address is given", async () => {
    const token = await linkFor();
    const response = await open(token, { client: "192.0.2.44" });
    const requestId = response.headers.get("x-request-id");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const line = lines.find((l) => l.requestId === requestId);
    expect(line).toMatchObject({
      path: "/links/[token]",
      client: "192.0.2.44",
      status: 200,
    });
    expect(JSON.stringify(lines)).not.toContain(token);
  });
});
