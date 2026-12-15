import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ErrorResponse,
  VisitClaim,
  VisitDetail,
} from "@nextreception/contract";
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
import { hashLinkToken, newLinkToken } from "../host-links.js";
import { hostLinkActions } from "../link-actions.js";
import { createLogger } from "../logger.js";
import { seedSettings } from "../settings.js";
import { type VisitEvent, VisitEvents } from "../visit-events.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";
import { linkRoutes } from "./links.js";

// What host links do, through the whole app. Claiming a visit (brief 4,
// D3), by a link in the arrival email and from the dashboard: the first
// claim wins, and everyone else told is emailed that it's handled. Signing
// a visitor out by link (D4). Every person, place and visit is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  // Bea is an admin and one of HRT's people; the other admin isn't.
  adminEmails: new Set(["bea@example.org", "admin@example.org"]),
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
  filesDir: mkdtempSync(join(tmpdir(), "nextreception-claims-")),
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
// 10:00 am in Brisbane, the morning after the visits signed in; the site's
// end-of-day sign-out is 23:59.
const NOW = new Date("2026-12-11T00:00:00Z");
const PHOTO = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let siteId = 0;
let deviceId = 0;
let photoFileId = 0;
let nextKey = 0;
let queued = 0;
const people: Record<string, number> = {};

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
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
  siteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: location.id,
        displayName: "Example North",
        timezone: "Australia/Brisbane",
      },
    })
  ).id;
  deviceId = (await db.device.create({ data: { siteId, name: "Front desk" } }))
    .id;
  const department = await db.department.create({
    data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
  });
  let hrtId = 100;
  for (const first of ["Sam", "Bea", "Dan"]) {
    hrtId += 1;
    people[first] = (
      await db.person.create({
        data: {
          hrtId,
          firstName: first,
          lastName: "Example",
          legalFirstName: first,
          legalLastName: "Example",
          title: "Staff",
          departmentId: department.id,
          locationId: location.id,
          isActive: true,
          derivedEmail: `${first.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  }
  writeFileSync(join(config.filesDir, "photo-1.jpg"), PHOTO);
  photoFileId = (
    await db.storedFile.create({
      data: {
        kind: "VISITOR_PHOTO",
        path: "photo-1.jpg",
        mimeType: "image/jpeg",
        bytes: PHOTO.length,
        deleteAfter: new Date("2099-01-01T00:00:00Z"),
      },
    })
  ).id;

  const onNotificationsQueued = () => {
    queued += 1;
  };
  visitEvents.subscribe((event) => heard.push(event));
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: noSync,
    onNotificationsQueued,
    now: () => NOW,
    visitEvents,
  });
  const links = linkRoutes({
    db,
    organisationName: "Example Org",
    logger,
    now: () => NOW,
    actions: hostLinkActions({
      db,
      filesDir: config.filesDir,
      onNotificationsQueued,
      visitEvents,
    }),
  });
  server = createApp(config, { logger, api, links }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
  rmSync(config.filesDir, { recursive: true, force: true });
});
// The changes the live updates heard of (brief 5, B1), in each test.
const visitEvents = new VisitEvents();
const heard: VisitEvent[] = [];
beforeEach(() => {
  queued = 0;
  heard.length = 0;
});

const person = (first: string) => people[first] ?? 0;

// A visit for Sam, as a sign-in leaves it: Sam and Bea told, each with a
// link (Claim unless said). Their tokens.
async function visitFor({
  buttonType = "CHECK_IN",
  status = "SIGNED_IN",
  action = "CLAIM",
}: {
  buttonType?: "CHECK_IN" | "DELIVERY";
  status?: "SIGNED_IN" | "SIGNED_OUT" | "DELIVERED";
  action?: "CLAIM" | "SIGN_OUT" | "SET_WINDOW" | "MARK_AWAY";
} = {}) {
  nextKey += 1;
  const visit = await db.visit.create({
    data: {
      siteId,
      buttonName: "Visitors",
      buttonLabel: "Visiting",
      buttonType,
      visitorName: buttonType === "DELIVERY" ? "" : "Alex Sample",
      courierName: buttonType === "DELIVERY" ? "Example Freight" : null,
      hostPersonId: person("Sam"),
      hostName: "Sam Example",
      status,
      signedInAt: new Date("2026-12-10T23:05:00Z"),
      signInDeviceId: deviceId,
      signInKey: `key-${String(nextKey)}`,
      photoFileId: buttonType === "DELIVERY" ? null : photoFileId,
      deleteAfter: new Date("2099-01-01T00:00:00Z"),
    },
  });
  const tokens: Record<string, string> = {};
  for (const first of ["Sam", "Bea"]) {
    const notification = await db.notification.create({
      data: {
        kind: "ARRIVAL",
        visitId: visit.id,
        personId: person(first),
        toEmail: `${first.toLowerCase()}@example.org`,
        status: "SENT",
      },
    });
    const { token, tokenHash } = newLinkToken();
    await db.hostLink.create({
      data: {
        tokenHash,
        notificationId: notification.id,
        personId: person(first),
        visitId: action === "MARK_AWAY" ? null : visit.id,
        action,
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      },
    });
    tokens[first] = token;
  }
  return {
    id: visit.id,
    sam: tokens.Sam ?? "",
    bea: tokens.Bea ?? "",
  };
}

const viaCaddy = { "X-Proxy-Secret": config.proxySecret };
// Each link request from its own address, so the links' rate limit (per
// address) never comes into it here.
let nextClient = 0;
const fromNewClient = () => {
  nextClient += 1;
  return {
    "X-Forwarded-For": `10.${String(Math.floor(nextClient / 250))}.0.${String(nextClient % 250)}`,
  };
};
const openLink = (token: string) =>
  fetch(`${base}/links/${token}`, {
    headers: { ...viaCaddy, ...fromNewClient() },
  });
const pressLink = (token: string, body = "") =>
  fetch(`${base}/links/${token}`, {
    method: "POST",
    headers: {
      ...viaCaddy,
      ...fromNewClient(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
const claimByApi = (id: number, email: string) =>
  fetch(`${base}/api/visits/${String(id)}/claim`, {
    method: "POST",
    headers: {
      ...viaCaddy,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
    },
  });

const claimOf = (id: number) =>
  db.visit.findUniqueOrThrow({
    where: { id },
    select: { claimedByPersonId: true, claimedAt: true },
  });
const handledFor = (visitId: number) =>
  db.notification.findMany({
    where: { visitId, kind: "HANDLED_BY_OTHER" },
    orderBy: { id: "asc" },
    select: { personId: true, toEmail: true, status: true },
  });
const usedAt = async (token: string) =>
  (
    await db.hostLink.findUniqueOrThrow({
      where: { tokenHash: hashLinkToken(token) },
    })
  ).usedAt;

describe("claiming by link", () => {
  test("the page shows who, where and when, with the photo, and claims nothing", async () => {
    const visit = await visitFor();
    const response = await openLink(visit.sam);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<h1>Alex Sample has arrived at Example North</h1>");
    expect(html).toContain("They signed in at 9:05 am AEST.");
    expect(html).toContain(
      `<img src="data:image/jpeg;base64,${PHOTO.toString("base64")}"`,
    );
    expect(html).toContain("Claim this visitor</button>");
    expect((await claimOf(visit.id)).claimedByPersonId).toBeNull();
    expect(await usedAt(visit.sam)).toBeNull();
  });

  test("its button claims, once, tells the others, and the link is used", async () => {
    const visit = await visitFor();
    const response = await pressLink(visit.sam);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("You&#39;ve claimed this visitor");
    expect((await claimOf(visit.id)).claimedByPersonId).toBe(person("Sam"));
    expect(await usedAt(visit.sam)).not.toBeNull();
    expect(await handledFor(visit.id)).toEqual([
      { personId: person("Bea"), toEmail: "bea@example.org", status: "QUEUED" },
    ]);
    expect(queued).toBe(1);
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "visit.claimed", entityId: String(visit.id) },
    });
    expect(audit).toMatchObject({
      actor: "sam@example.org",
      summary: `Visit ${String(visit.id)} claimed from a link in an email`,
    });
    expect(audit.details).toEqual({
      siteId,
      personId: person("Sam"),
      via: "HOST_LINK",
    });
    expect(heard).toEqual([{ visitId: visit.id, siteId, change: "CLAIMED" }]);
    // Used: it says so.
    expect((await openLink(visit.sam)).status).toBe(410);
  });

  test("a later claim is told who has it, and changes nothing", async () => {
    const visit = await visitFor();
    await pressLink(visit.sam);
    queued = 0;
    heard.length = 0;
    for (const response of [
      await openLink(visit.bea),
      await pressLink(visit.bea),
    ]) {
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("Sam Example has claimed this visitor");
      expect(html).not.toContain("<form");
      expect(html).not.toContain("<img");
    }
    expect((await claimOf(visit.id)).claimedByPersonId).toBe(person("Sam"));
    expect(await handledFor(visit.id)).toHaveLength(1);
    expect(await usedAt(visit.bea)).toBeNull();
    expect(queued).toBe(0);
    expect(heard).toEqual([]);
  });

  test("of two claims at once, one wins", async () => {
    const visit = await visitFor();
    const pages = await Promise.all([
      pressLink(visit.sam).then((r) => r.text()),
      pressLink(visit.bea).then((r) => r.text()),
    ]);
    const won = pages.filter((p) => p.includes("You&#39;ve claimed")).length;
    expect(won).toBe(1);
    const { claimedByPersonId } = await claimOf(visit.id);
    expect(await handledFor(visit.id)).toHaveLength(1);
    expect((await handledFor(visit.id))[0]?.personId).not.toBe(
      claimedByPersonId,
    );
  });

  test("a delivery is claimed the same way", async () => {
    const visit = await visitFor({
      buttonType: "DELIVERY",
      status: "DELIVERED",
    });
    const page = await (await openLink(visit.sam)).text();
    expect(page).toContain(
      "A delivery from Example Freight has arrived at Example North",
    );
    expect(page).toContain("It came at 9:05 am AEST.");
    expect(page).toContain("Claim this delivery</button>");
    expect(page).not.toContain("<img");
    expect(await (await pressLink(visit.sam)).text()).toContain(
      "You&#39;ve claimed this delivery",
    );
  });

  test("a visitor who has signed out can't be claimed", async () => {
    const visit = await visitFor({ status: "SIGNED_OUT" });
    const response = await pressLink(visit.sam);
    expect(response.status).toBe(410);
    expect(await response.text()).toContain("This visit has ended");
    expect((await claimOf(visit.id)).claimedByPersonId).toBeNull();
  });
});

describe("POST /api/visits/{id}/claim", () => {
  test("claims for someone who may act on it, and says who has it after", async () => {
    const visit = await visitFor();
    const response = await claimByApi(visit.id, "bea@example.org");
    expect(response.status).toBe(200);
    const claim = VisitClaim.parse(await response.json());
    expect(claim.alreadyClaimed).toBe(false);
    expect(claim.visit.claimedByName).toBe("Bea Example");
    expect(claim.visit.claimedAt).not.toBeNull();
    // Sam was told too, so Sam is emailed.
    expect(await handledFor(visit.id)).toEqual([
      { personId: person("Sam"), toEmail: "sam@example.org", status: "QUEUED" },
    ]);
    expect(queued).toBe(1);
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "visit.claimed", entityId: String(visit.id) },
    });
    expect(audit.summary).toBe(
      `Visit ${String(visit.id)} claimed from the dashboard`,
    );
    expect(heard).toEqual([{ visitId: visit.id, siteId, change: "CLAIMED" }]);

    // Again: nothing changes, and it says so.
    const again = VisitClaim.parse(
      await (await claimByApi(visit.id, "bea@example.org")).json(),
    );
    expect(again.alreadyClaimed).toBe(true);
    expect(again.visit.claimedByName).toBe("Bea Example");
    expect(await handledFor(visit.id)).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  test("once claimed, someone else told is told who has it, and can't act on it (D96)", async () => {
    const visit = await visitFor();
    await claimByApi(visit.id, "bea@example.org");
    queued = 0;
    // Sam, the host, was told too, and isn't an admin.
    const response = await claimByApi(visit.id, "sam@example.org");
    expect(response.status).toBe(200);
    const claim = VisitClaim.parse(await response.json());
    expect(claim.alreadyClaimed).toBe(true);
    expect(claim.visit.claimedByName).toBe("Bea Example");
    expect(claim.visit.canAct).toBe(false);
    expect((await claimOf(visit.id)).claimedByPersonId).toBe(person("Bea"));
    expect(queued).toBe(0);
  });

  test("a link for a visit claimed in the dashboard says who has it", async () => {
    const visit = await visitFor();
    await claimByApi(visit.id, "bea@example.org");
    expect(await (await openLink(visit.sam)).text()).toContain(
      "Bea Example has claimed this visitor",
    );
  });

  test("refuses someone who isn't one of HRT's people", async () => {
    const visit = await visitFor();
    const response = await claimByApi(visit.id, "admin@example.org");
    expect(response.status).toBe(403);
    expect((await claimOf(visit.id)).claimedByPersonId).toBeNull();
  });

  test("refuses someone who may not act on the visit", async () => {
    const visit = await visitFor();
    const response = await claimByApi(visit.id, "dan@example.org");
    expect(response.status).toBe(404);
    expect((await claimOf(visit.id)).claimedByPersonId).toBeNull();
    expect(heard).toEqual([]);
  });

  test("refuses a visit that has ended", async () => {
    const visit = await visitFor({ status: "SIGNED_OUT" });
    const response = await claimByApi(visit.id, "bea@example.org");
    expect(response.status).toBe(409);
    const body = ErrorResponse.parse(await response.json());
    expect(body.error.details?.[0]?.rule).toBe("visit_signed_out");
    expect(heard).toEqual([]);
  });

  test("refuses a claim from another site's page", async () => {
    const visit = await visitFor();
    const response = await fetch(
      `${base}/api/visits/${String(visit.id)}/claim`,
      {
        method: "POST",
        headers: {
          ...viaCaddy,
          "X-User-Email": "bea@example.org",
          "Sec-Fetch-Site": "cross-site",
        },
      },
    );
    expect(response.status).toBe(403);
    expect((await claimOf(visit.id)).claimedByPersonId).toBeNull();
  });
});

describe("signing out by link (D4)", () => {
  const stateOf = (id: number) =>
    db.visit.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        signedOutAt: true,
        signOutMethod: true,
        signedOutBy: true,
      },
    });

  test("the page asks, and signs nobody out", async () => {
    const visit = await visitFor({ action: "SIGN_OUT" });
    const response = await openLink(visit.sam);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<h1>Sign Alex Sample out?</h1>");
    expect(html).toContain("They signed in at 9:05 am AEST, at Example North.");
    expect(html).toContain("Sign them out</button>");
    expect(html).not.toContain("<img");
    expect((await stateOf(visit.id)).status).toBe("SIGNED_IN");
  });

  test("its button signs them out as HOST_LINK, by the person, once", async () => {
    const visit = await visitFor({ action: "SIGN_OUT" });
    const response = await pressLink(visit.bea);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Alex Sample is signed out");
    const state = await stateOf(visit.id);
    expect(state).toMatchObject({
      status: "SIGNED_OUT",
      signOutMethod: "HOST_LINK",
      signedOutBy: "bea@example.org",
    });
    expect(state.signedOutAt).not.toBeNull();
    expect(await usedAt(visit.bea)).not.toBeNull();
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "visit.signed_out", entityId: String(visit.id) },
    });
    expect(audit).toMatchObject({
      actor: "bea@example.org",
      summary: `Visit ${String(visit.id)} signed out from a link in an email`,
    });
    expect(audit.details).toEqual({ siteId, method: "HOST_LINK" });
    expect(heard).toEqual([
      { visitId: visit.id, siteId, change: "SIGNED_OUT" },
    ]);

    // Doing it again is harmless: the visit has ended, and nothing changes.
    for (const token of [visit.bea, visit.sam]) {
      const again = await pressLink(token);
      expect(again.status).toBe(410);
    }
    expect(await stateOf(visit.id)).toEqual(state);
    expect(
      await db.auditEvent.count({
        where: { action: "visit.signed_out", entityId: String(visit.id) },
      }),
    ).toBe(1);
    expect(heard).toHaveLength(1);
  });

  test("of two presses at once, one signs out", async () => {
    const visit = await visitFor({ action: "SIGN_OUT" });
    const statuses = await Promise.all([
      pressLink(visit.sam).then((r) => r.status),
      pressLink(visit.bea).then((r) => r.status),
    ]);
    expect(statuses.sort()).toEqual([200, 410]);
    expect(
      await db.auditEvent.count({
        where: { action: "visit.signed_out", entityId: String(visit.id) },
      }),
    ).toBe(1);
    expect(heard).toEqual([
      { visitId: visit.id, siteId, change: "SIGNED_OUT" },
    ]);
  });
});

describe("when they'll leave (F1)", () => {
  const windowOf = async (id: number) =>
    (
      await db.visit.findUniqueOrThrow({
        where: { id },
        select: { expectedOutAt: true },
      })
    ).expectedOutAt;
  const setByApi = (id: number, body: unknown, email = "bea@example.org") =>
    fetch(`${base}/api/visits/${String(id)}/window`, {
      method: "PATCH",
      headers: {
        ...viaCaddy,
        "X-User-Email": email,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

  test("the link's page asks, with a time field, and changes nothing", async () => {
    const visit = await visitFor({ action: "SET_WINDOW" });
    const html = await (await openLink(visit.sam)).text();
    expect(html).toContain("<h1>When will Alex Sample leave?</h1>");
    expect(html).toContain('name="until" type="time" value=""');
    expect(html).toContain("Set the time</button>");
    expect(await windowOf(visit.id)).toBeNull();
  });

  test("its button sets the window, and the link can be used again", async () => {
    const visit = await visitFor({ action: "SET_WINDOW" });
    const response = await pressLink(visit.sam, "until=14%3A30");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(
      "Alex Sample is expected to leave at 2:30 pm AEST",
    );
    expect(await windowOf(visit.id)).toEqual(new Date("2026-12-11T04:30:00Z"));
    expect(await usedAt(visit.sam)).toBeNull();
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "visit.window_set", entityId: String(visit.id) },
    });
    expect(audit).toMatchObject({
      actor: "sam@example.org",
      summary: `Visit ${String(visit.id)}'s window set to end at 14:30 from a link in an email`,
    });
    expect(audit.details).toEqual({
      siteId,
      expectedOutAt: "2026-12-11T04:30:00.000Z",
      via: "HOST_LINK",
    });
    expect(heard).toEqual([
      { visitId: visit.id, siteId, change: "WINDOW_SET" },
    ]);

    // Again, later: the page shows the time set, and it moves.
    expect(await (await openLink(visit.sam)).text()).toContain('value="14:30"');
    expect((await pressLink(visit.sam, "until=16%3A00")).status).toBe(200);
    expect(await windowOf(visit.id)).toEqual(new Date("2026-12-11T06:00:00Z"));
    expect(heard).toHaveLength(2);
  });

  test("a time that has passed, or isn't a time, is refused on the page", async () => {
    const visit = await visitFor({ action: "SET_WINDOW" });
    const past = await pressLink(visit.sam, "until=09%3A00");
    expect(past.status).toBe(400);
    const html = await past.text();
    expect(html).toContain("That time has passed. Pick a time later today.");
    expect(html).toContain('value="09:00"');
    for (const body of ["until=soon", ""]) {
      const response = await pressLink(visit.sam, body);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("A time of day is 24-hour HH:MM");
    }
    expect(await windowOf(visit.id)).toBeNull();
    expect(heard).toEqual([]);
  });

  test("PATCH /api/visits/{id}/window sets it for someone who may act on the visit", async () => {
    const visit = await visitFor();
    const response = await setByApi(visit.id, { until: "15:15" });
    expect(response.status).toBe(200);
    const detail = VisitDetail.parse(await response.json());
    expect(detail.expectedOutAt).toBe("2026-12-11T05:15:00.000Z");
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "visit.window_set", entityId: String(visit.id) },
    });
    expect(audit.actor).toBe("bea@example.org");
    expect(audit.summary).toContain("from the dashboard");
    expect(heard).toEqual([
      { visitId: visit.id, siteId, change: "WINDOW_SET" },
    ]);
  });

  test("the API refuses a time that has passed, a bad one, and visits it can't change", async () => {
    const visit = await visitFor();
    const past = await setByApi(visit.id, { until: "09:59" });
    expect(past.status).toBe(400);
    expect(ErrorResponse.parse(await past.json()).error.details?.[0]).toEqual({
      path: "until",
      rule: "window_in_past",
    });
    expect((await setByApi(visit.id, { until: "3pm" })).status).toBe(400);
    expect((await setByApi(visit.id, { until: "15:00", more: 1 })).status).toBe(
      400,
    );
    expect(
      (await setByApi(visit.id, { until: "15:00" }, "dan@example.org")).status,
    ).toBe(404);
    expect(await windowOf(visit.id)).toBeNull();

    const left = await visitFor({ status: "SIGNED_OUT" });
    const leftResponse = await setByApi(left.id, { until: "15:00" });
    expect(leftResponse.status).toBe(409);
    expect(
      ErrorResponse.parse(await leftResponse.json()).error.details?.[0]?.rule,
    ).toBe("visit_signed_out");
    const delivery = await visitFor({
      buttonType: "DELIVERY",
      status: "DELIVERED",
    });
    const deliveryResponse = await setByApi(delivery.id, { until: "15:00" });
    expect(deliveryResponse.status).toBe(409);
    expect(
      ErrorResponse.parse(await deliveryResponse.json()).error.details?.[0]
        ?.rule,
    ).toBe("delivery_not_signed_in");
    expect(heard).toEqual([]);
  });
});

describe("I'm away by link (G1)", () => {
  test("the page says who gets your emails, asks the last day, and changes nothing", async () => {
    await db.person.update({
      where: { id: person("Sam") },
      data: { backupPersonId: person("Bea") },
    });
    const visit = await visitFor({ action: "MARK_AWAY" });
    const html = await (await openLink(visit.sam)).text();
    expect(html).toContain("<h1>Are you away?</h1>");
    expect(html).toContain("They go to your backup, Bea Example.");
    expect(html).toContain(
      'name="lastDay" type="date" value="2026-12-11" min="2026-12-11" max="2027-03-11"',
    );
    expect(html).toContain("I&#39;m away</button>");
    // Bea has no backup.
    expect(await (await openLink(visit.bea)).text()).toContain(
      "You have no backup who can take them",
    );
    expect(await db.awayPeriod.count()).toBe(0);
  });

  test("its button sets you away from today, once", async () => {
    const visit = await visitFor({ action: "MARK_AWAY" });
    const response = await pressLink(visit.sam, "lastDay=2026-12-12");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("You&#39;re away until Saturday 12 December");
    expect(html).toContain("They go to your backup, Bea Example.");
    expect(
      await db.awayPeriod.findUniqueOrThrow({
        where: { personId: person("Sam") },
        select: { firstDay: true, lastDay: true, setVia: true, setBy: true },
      }),
    ).toEqual({
      firstDay: "2026-12-11",
      lastDay: "2026-12-12",
      setVia: "EMAIL_LINK",
      setBy: "sam@example.org",
    });
    expect(await usedAt(visit.sam)).not.toBeNull();
    expect((await openLink(visit.sam)).status).toBe(410);
    await db.awayPeriod.deleteMany();
  });

  test("a day too far ahead, or not a day, is refused on the page", async () => {
    const visit = await visitFor({ action: "MARK_AWAY" });
    const far = await pressLink(visit.sam, "lastDay=2027-06-01");
    expect(far.status).toBe(400);
    expect(await far.text()).toContain("at most 90 days from today");
    const bad = await pressLink(visit.sam, "lastDay=soon");
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("Pick a date");
    expect(await usedAt(visit.sam)).toBeNull();
    expect(await db.awayPeriod.count()).toBe(0);
  });
});
