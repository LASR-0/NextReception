import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ErrorResponse, type VisitEvent } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import {
  type EventStreams,
  MAX_STREAMS_PER_PERSON,
  TOO_MANY_STREAMS,
  createEventStreams,
} from "../event-streams.js";
import { createLogger } from "../logger.js";
import { seedSettings } from "../settings.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { VisitEvents } from "../visit-events.js";
import { apiRoutes } from "./index.js";

// GET /api/events, the live updates (brief 5, B2; D107). Every person and
// place is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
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
// Short, so a test sees one.
const HEARTBEAT_MS = 200;

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let siteId = 0;
let deviceId = 0;
let nextKey = 0;
const visitEvents = new VisitEvents();
let streams: EventStreams;
const people: Record<string, number> = {};
const person = (first: string) => people[first] ?? 0;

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

  streams = createEventStreams({
    db,
    visitEvents,
    logger,
    heartbeatMs: HEARTBEAT_MS,
  });
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: noSync,
    visitEvents,
    eventStreams: streams,
  });
  server = createApp(config, { logger, api }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  streams.closeAll();
  server.close();
  await testDb.close();
});

// A visit at the site that these people were told of: under D96 they're
// responsible for it, and nobody else (but admins) may see it.
async function visitToldTo(...firsts: string[]) {
  nextKey += 1;
  const visit = await db.visit.create({
    data: {
      siteId,
      buttonName: "Visitors",
      buttonLabel: "Visiting",
      buttonType: "CHECK_IN",
      visitorName: "Alex Sample",
      status: "SIGNED_IN",
      signedInAt: new Date("2026-12-10T23:05:00Z"),
      signInDeviceId: deviceId,
      signInKey: `key-${String(nextKey)}`,
      deleteAfter: new Date("2099-01-01T00:00:00Z"),
    },
  });
  for (const first of firsts) {
    await tellOf(visit.id, first);
  }
  return visit.id;
}

const tellOf = (visitId: number, first: string) =>
  db.notification.create({
    data: {
      kind: "ARRIVAL",
      visitId,
      personId: person(first),
      toEmail: `${first.toLowerCase()}@example.org`,
      status: "SENT",
    },
  });

interface Message {
  event: string;
  data: unknown;
}

// A page's stream: its response, and the messages read from it so far.
async function openStream(email: string) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      Accept: "text/event-stream",
    },
    signal: controller.signal,
  });
  const messages: Message[] = [];
  let ended = false;
  if (response.ok && response.body !== null) {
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
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const field = (name: string) =>
              block
                .split("\n")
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
      ended = true;
    })();
  }
  const visits = () =>
    messages
      .filter((m) => m.event === "visit")
      .map((m) => m.data as VisitEvent);
  return {
    response,
    messages,
    visits,
    ended: () => ended,
    close: () => {
      controller.abort();
    },
  };
}
type Stream = Awaited<ReturnType<typeof openStream>>;

const ready = (stream: Stream) =>
  vi.waitFor(() => {
    expect(stream.messages[0]?.event).toBe("ready");
  });

const event = (
  visitId: number,
  change: VisitEvent["change"] = "SIGNED_IN",
): VisitEvent => ({ visitId, siteId, change });

describe("GET /api/events", () => {
  test("opens a server-sent events stream, never cached, that says it's ready", async () => {
    const stream = await openStream("sam@example.org");
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get("content-type")).toBe(
      "text/event-stream; charset=utf-8",
    );
    expect(stream.response.headers.get("cache-control")).toBe("no-store");
    await ready(stream);
    expect(stream.messages[0]).toEqual({ event: "ready", data: {} });
    stream.close();
  });

  test("tells each person of the visits they may see, and nobody of the rest", async () => {
    const toSam = await visitToldTo("Sam");
    const toBea = await visitToldTo("Bea");
    // Everyone may see the last, so once each stream has it, it has
    // everything before it too (they're sent in order).
    const toAll = await visitToldTo("Sam", "Bea", "Dan");
    const admin = await openStream("admin@example.org");
    const sam = await openStream("sam@example.org");
    const bea = await openStream("bea@example.org");
    const dan = await openStream("dan@example.org");
    const all = [admin, sam, bea, dan];
    await Promise.all(all.map(ready));

    visitEvents.publish(event(toSam));
    visitEvents.publish(event(toBea, "CLAIMED"));
    visitEvents.publish(event(toAll, "WINDOW_SET"));
    await vi.waitFor(() => {
      for (const stream of all) {
        expect(stream.visits().at(-1)).toEqual(event(toAll, "WINDOW_SET"));
      }
    });

    expect(admin.visits()).toEqual([
      event(toSam),
      event(toBea, "CLAIMED"),
      event(toAll, "WINDOW_SET"),
    ]);
    expect(sam.visits()).toEqual([event(toSam), event(toAll, "WINDOW_SET")]);
    expect(bea.visits()).toEqual([
      event(toBea, "CLAIMED"),
      event(toAll, "WINDOW_SET"),
    ]);
    expect(dan.visits()).toEqual([event(toAll, "WINDOW_SET")]);
    for (const stream of all) stream.close();
  });

  test("decides who may hear when the visit changes, not when the page opened", async () => {
    const visitId = await visitToldTo("Sam");
    const bea = await openStream("bea@example.org");
    await ready(bea);
    const sentinel = await visitToldTo("Bea");

    visitEvents.publish(event(visitId));
    visitEvents.publish(event(sentinel));
    await vi.waitFor(() => {
      expect(bea.visits().at(-1)).toEqual(event(sentinel));
    });
    expect(bea.visits()).toEqual([event(sentinel)]);

    // Bea is told of it as well (a backup standing in, say): now she hears.
    await tellOf(visitId, "Bea");
    visitEvents.publish(event(visitId, "CLAIMED"));
    await vi.waitFor(() => {
      expect(bea.visits().at(-1)).toEqual(event(visitId, "CLAIMED"));
    });
    bea.close();
  });

  test("sends ids and what happened only, whatever the event carried", async () => {
    const visitId = await visitToldTo("Sam");
    const sam = await openStream("sam@example.org");
    await ready(sam);
    visitEvents.publish({
      ...event(visitId),
      visitorName: "Alex Sample",
    } as VisitEvent);
    await vi.waitFor(() => {
      expect(sam.visits()).toHaveLength(1);
    });
    expect(sam.visits()[0]).toEqual(event(visitId));
    sam.close();
  });

  test("says nothing of a visit that no longer exists", async () => {
    const admin = await openStream("admin@example.org");
    await ready(admin);
    const sentinel = await visitToldTo();
    visitEvents.publish(event(999_999));
    visitEvents.publish(event(sentinel));
    await vi.waitFor(() => {
      expect(admin.visits().at(-1)).toEqual(event(sentinel));
    });
    expect(admin.visits()).toEqual([event(sentinel)]);
    admin.close();
  });

  test("sends a heartbeat while nothing happens", async () => {
    const sam = await openStream("sam@example.org");
    await vi.waitFor(() => {
      expect(
        sam.messages.filter((m) => m.event === "heartbeat").length,
      ).toBeGreaterThanOrEqual(2);
    });
    expect(sam.messages.find((m) => m.event === "heartbeat")).toEqual({
      event: "heartbeat",
      data: {},
    });
    sam.close();
  });

  test("stops listening when the page closes", async () => {
    // The pages earlier tests closed may still be closing.
    await vi.waitFor(() => {
      expect(streams.count).toBe(0);
    });
    expect(visitEvents.listenerCount).toBe(0);
    const sam = await openStream("sam@example.org");
    await ready(sam);
    expect(visitEvents.listenerCount).toBe(1);
    expect(streams.count).toBe(1);
    sam.close();
    await vi.waitFor(() => {
      expect(visitEvents.listenerCount).toBe(0);
    });
    expect(streams.count).toBe(0);
  });

  test(`refuses a person's stream past ${String(MAX_STREAMS_PER_PERSON)}, and takes one again once another closes`, async () => {
    const open = await Promise.all(
      Array.from({ length: MAX_STREAMS_PER_PERSON }, () =>
        openStream("bea@example.org"),
      ),
    );
    await Promise.all(open.map(ready));

    const refused = await openStream("bea@example.org");
    expect(refused.response.status).toBe(429);
    expect(
      ErrorResponse.parse(await refused.response.json()).error.message,
    ).toBe(TOO_MANY_STREAMS);
    // Someone else is unaffected.
    const sam = await openStream("sam@example.org");
    expect(sam.response.status).toBe(200);
    sam.close();

    open[0]?.close();
    await vi.waitFor(async () => {
      const again = await openStream("bea@example.org");
      expect(again.response.status).toBe(200);
      open[0] = again;
    });
    for (const stream of open) stream.close();
  });

  test("ends every stream at shutdown", async () => {
    const sam = await openStream("sam@example.org");
    const bea = await openStream("bea@example.org");
    await Promise.all([ready(sam), ready(bea)]);
    streams.closeAll();
    await vi.waitFor(() => {
      expect(sam.ended()).toBe(true);
      expect(bea.ended()).toBe(true);
    });
    await vi.waitFor(() => {
      expect(streams.count).toBe(0);
    });
  });

  test("refuses anyone not signed in", async () => {
    const response = await fetch(`${base}/api/events`, {
      headers: { "X-Proxy-Secret": config.proxySecret },
    });
    expect(response.status).toBe(401);
  });
});
