import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Button,
  DevicePairingCode,
  KioskConfig,
  KioskPairing,
  KioskSignIn,
  VisitClaim,
  VisitDetail,
  type VisitEvent,
  VisitList,
  VisitSignOut,
} from "@nextreception/contract";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import type { Config } from "./config.js";
import type { Database } from "./db.js";
import { type EventStreams, createEventStreams } from "./event-streams.js";
import { createLogger } from "./logger.js";
import { createPairingGuard } from "./pairing-guard.js";
import { RateLimiter } from "./rate-limit.js";
import { seedSettings } from "./settings.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";
import { VisitEvents } from "./visit-events.js";
import { apiRoutes } from "./routes/index.js";
import { kioskRoutes } from "./routes/kiosk.js";

// A visit, live (brief 5, I2): a visitor signs in at the kiosk, and the
// host's open Visits page hears of it within 5 seconds, fetches it through
// the normal routes, claims it, says when they'll leave and signs them out,
// each change reaching the open pages within 5 seconds too. The app is put
// together as main.ts does it, one event bus shared by the kiosk and the
// dashboard's routes, and every request goes in as Caddy sends it. The
// site is set up and published through the admin routes, and the iPad
// paired, as an admin would. whole-visit.test.ts walks the rest of a
// visit (the emails and their links, the kiosk's sign-out, the scheduler).
// Every site, person and visitor is invented.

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
  filesDir: mkdtempSync(join(tmpdir(), "nextreception-whole-path-")),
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
// The acceptance criterion: on an open page within 5 seconds.
const WITHIN_MS = 5000;

// The kiosk and the routes go by the real clock, so the site is put in a
// fixed-offset zone where it's about midday now: a time to leave is then
// always still to come today, whenever the test runs. "Etc/GMT-10" is
// UTC+10 (the sign is the other way round).
function zoneNearMidday(now: Date): string {
  let best = 0;
  for (let offset = -12; offset <= 14; offset += 1) {
    const hour = (h: number) => (((now.getUTCHours() + h) % 24) + 24) % 24;
    if (Math.abs(hour(offset) - 12) < Math.abs(hour(best) - 12)) best = offset;
  }
  if (best === 0) return "Etc/GMT";
  return best > 0 ? `Etc/GMT-${String(best)}` : `Etc/GMT+${String(-best)}`;
}

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let streams: EventStreams;
let siteId = 0;
let timeZone = "";
let hostId = 0;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  timeZone = zoneNearMidday(new Date());
  const location = await db.location.create({
    data: {
      hrtId: 1,
      name: "Example North",
      state: "QLD",
      timezone: timeZone,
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
        timezone: timeZone,
      },
    })
  ).id;
  const department = await db.department.create({
    data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
  });
  let hrtId = 100;
  const person = async (first: string) => {
    hrtId += 1;
    return (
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
  };
  hostId = await person("Alex");
  // At the same site, but not told of the visit: may not see it (D69).
  await person("Robin");

  // As main.ts: one bus, which the kiosk's sign-in and the dashboard's
  // routes publish to and the streams read from.
  const visitEvents = new VisitEvents(logger);
  streams = createEventStreams({ db, visitEvents, logger });
  const branding = { name: "Example Org", logo: null };
  server = createApp(config, {
    logger,
    api: apiRoutes({
      branding,
      db,
      filesDir: config.filesDir,
      hrtSync: noSync,
      visitEvents,
      eventStreams: streams,
    }),
    kiosk: kioskRoutes({
      branding,
      db,
      filesDir: config.filesDir,
      limiter: new RateLimiter(logger),
      pairingGuard: createPairingGuard({ logger }),
      visitEvents,
    }),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  streams.closeAll();
  server.close();
  await testDb.close();
  rmSync(config.filesDir, { recursive: true, force: true });
});

// A request as Caddy sends it on: the proxy secret, and for the dashboard
// the signed-in person's email and the browser's same-origin mark.
function viaCaddy(
  method: string,
  path: string,
  { body, headers = {} }: { body?: unknown; headers?: Record<string, string> },
) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const as = (email: string) => (method: string, path: string, body?: unknown) =>
  viaCaddy(method, path, {
    body,
    headers: { "X-User-Email": email, "Sec-Fetch-Site": "same-origin" },
  });
const asAdmin = as("admin@example.org");
const asHost = as("alex@example.org");

async function ok<T>(
  response: Promise<Response>,
  schema: { parse: (body: unknown) => T },
  status = 200,
): Promise<T> {
  const answer = await response;
  expect(answer.status).toBe(status);
  return schema.parse(await answer.json());
}

interface Message {
  event: string;
  data: unknown;
}

// An open page's stream, read as the browser's EventSource would.
async function openPage(email: string) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      Accept: "text/event-stream",
    },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const messages: Message[] = [];
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end = buffer.indexOf("\n\n");
        while (end >= 0) {
          const lines = buffer.slice(0, end).split("\n");
          buffer = buffer.slice(end + 2);
          const field = (name: string) =>
            lines
              .find((line) => line.startsWith(`${name}: `))
              ?.slice(name.length + 2);
          messages.push({
            event: field("event") ?? "",
            data: JSON.parse(field("data") ?? "null") as unknown,
          });
          end = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // Closed by the test.
    }
  })();
  await vi.waitFor(() => {
    expect(messages[0]?.event).toBe("ready");
  });
  return {
    visits: () =>
      messages.filter((m) => m.event === "visit").map((m) => m.data),
    close: () => {
      controller.abort();
    },
  };
}
type Page = Awaited<ReturnType<typeof openPage>>;

// Does something, then waits for each page to hear of it: the time from
// the request's answer to the last page hearing, which must be within 5
// seconds.
async function heardWithin<T>(
  pages: Page[],
  expected: VisitEvent | ((answer: T) => VisitEvent),
  act: () => Promise<T>,
): Promise<T> {
  const before = pages.map((page) => page.visits().length);
  const answer = await act();
  const answered = performance.now();
  const event = typeof expected === "function" ? expected(answer) : expected;
  await vi.waitFor(
    () => {
      pages.forEach((page, index) => {
        expect(page.visits().slice(before[index])).toContainEqual(event);
      });
    },
    { timeout: WITHIN_MS, interval: 20 },
  );
  expect(performance.now() - answered).toBeLessThan(WITHIN_MS);
  return answer;
}

// The local time of day in the site's zone, HH:MM.
const timeOfDay = (at: string) =>
  new Intl.DateTimeFormat("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(at));

test("a kiosk sign-in reaches the host's open page, which claims it, sets when they'll leave and signs them out", async () => {
  // An admin sets the site up and publishes it, and pairs its iPad.
  const button = await ok(
    asAdmin("POST", `/api/sites/${String(siteId)}/buttons`, {
      type: "CHECK_IN",
      internalName: "Visitor sign-in",
      label: "Visiting someone",
      description: "For visitors",
      iconPreset: null,
      hostScope: "PEOPLE",
      defaultVisitMinutes: null,
      thanksHeader: "Thanks",
      thanksBody: "Take a seat.",
      returningVisitors: false,
      deliveryDirections: null,
      fields: [
        {
          type: "FULL_NAME",
          title: "Your full name",
          placeholder: null,
          required: true,
        },
        {
          type: "HOST",
          title: "Who are you here to see?",
          placeholder: null,
          required: true,
        },
      ],
      couriers: [],
      recipients: [],
    }),
    Button,
    201,
  );
  expect(
    (await asAdmin("POST", `/api/sites/${String(siteId)}/publish`)).status,
  ).toBe(200);
  const { pairingCode } = await ok(
    asAdmin("POST", "/api/devices", { siteId, name: "Front desk" }),
    DevicePairingCode,
    201,
  );
  const { token } = await ok(
    viaCaddy("POST", "/api/kiosk/pair", { body: { code: pairingCode } }),
    KioskPairing,
  );
  const kioskHeaders = {
    Authorization: `Bearer ${token}`,
    "Kiosk-Config-Version": "1",
  };
  const kiosk = await ok(
    viaCaddy("GET", "/api/kiosk/config", { headers: kioskHeaders }),
    KioskConfig,
  );
  const onKiosk = kiosk.buttons.find((b) => b.id === button.id);
  if (onKiosk === undefined || onKiosk.type === "SIGN_OUT") {
    throw new Error("The button isn't on the kiosk");
  }
  const fieldId = (type: string) =>
    onKiosk.fields.find((f) => f.type === type)?.id ?? 0;

  // The host, an admin and a colleague each have Visits open.
  const host = await openPage("alex@example.org");
  const admin = await openPage("admin@example.org");
  const colleague = await openPage("robin@example.org");
  const told = [host, admin];

  // The visitor signs in at the kiosk, picking the host.
  const { visitId } = await heardWithin(
    told,
    (answer: { visitId: number }) => ({
      visitId: answer.visitId,
      siteId,
      change: "SIGNED_IN",
    }),
    () =>
      ok(
        viaCaddy("POST", "/api/kiosk/sign-in", {
          headers: kioskHeaders,
          body: {
            signInKey: "live-visit-sign-in-000001",
            buttonId: button.id,
            answers: [
              {
                type: "FULL_NAME",
                fieldId: fieldId("FULL_NAME"),
                value: "Sam Visitor",
              },
              {
                type: "HOST",
                fieldId: fieldId("HOST"),
                host: { kind: "PERSON", personId: hostId },
              },
            ],
          },
        }),
        KioskSignIn,
        201,
      ),
  );

  // The page fetches what changed through the normal routes: the day's
  // list, waiting for a host, and the visit, which the host may act on.
  const list = await ok(
    asHost("GET", `/api/visits?siteId=${String(siteId)}`),
    VisitList,
  );
  expect(
    list.visits.map((v) => [v.id, v.visitorName, v.status, v.anyoneTold]),
  ).toEqual([[visitId, "Sam Visitor", "SIGNED_IN", true]]);
  const path = `/api/visits/${String(visitId)}`;
  const arrived = await ok(asHost("GET", path), VisitDetail);
  expect(arrived.canAct).toBe(true);
  expect(arrived.claimedByName).toBeNull();

  // The host claims it.
  const claim = await heardWithin(
    told,
    { visitId, siteId, change: "CLAIMED" },
    () => ok(asHost("POST", `${path}/claim`), VisitClaim),
  );
  expect(claim.alreadyClaimed).toBe(false);
  expect(claim.visit.claimedByName).toBe("Alex Example");

  // Says when they'll leave: the latest the page offers.
  const { latestLeave } = await ok(asHost("GET", path), VisitDetail);
  if (latestLeave === null) throw new Error("No time left to leave today");
  const until = timeOfDay(latestLeave);
  const windowed = await heardWithin(
    told,
    { visitId, siteId, change: "WINDOW_SET" },
    () => ok(asHost("PATCH", `${path}/window`, { until }), VisitDetail),
  );
  if (windowed.expectedOutAt === null) throw new Error("No window set");
  expect(timeOfDay(windowed.expectedOutAt)).toBe(until);

  // And signs them out.
  const signOut = await heardWithin(
    told,
    { visitId, siteId, change: "SIGNED_OUT" },
    () => ok(asHost("POST", `${path}/sign-out`), VisitSignOut),
  );
  expect(signOut.visit.status).toBe("SIGNED_OUT");

  // Each page heard the four changes in order, ids only; the colleague,
  // who may not see the visit, heard none of them.
  const changes = (
    ["SIGNED_IN", "CLAIMED", "WINDOW_SET", "SIGNED_OUT"] as const
  ).map((change) => ({ visitId, siteId, change }));
  expect(host.visits()).toEqual(changes);
  expect(admin.visits()).toEqual(changes);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(colleague.visits()).toEqual([]);
  expect((await as("robin@example.org")("GET", path)).status).toBe(404);

  for (const page of [host, admin, colleague]) page.close();
});
