import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Button,
  DevicePairingCode,
  HrtSyncStatus,
  KioskCheckIn,
  KioskConfig,
  KioskHostSearch,
  KioskPairing,
  KioskSignIn,
  KioskSignOut,
  KioskSignedInList,
  Site,
  SiteList,
  SiteSettingsInput,
  VisitDetail,
  VisitList,
  VisitSignOut,
} from "@nextreception/contract";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import { autoSignOutTask } from "./auto-sign-out.js";
import type { Config } from "./config.js";
import type { Database } from "./db.js";
import {
  type CapturedEmail,
  MemoryTransport,
  createEmailChannel,
} from "./email.js";
import { hostLinkActions } from "./link-actions.js";
import { hashLinkToken } from "./host-links.js";
import { createHrtClient } from "./hrt/client.js";
import { type SyncRunner, createSyncRunner } from "./hrt/runner.js";
import { createLogger } from "./logger.js";
import { createComposer } from "./notification-emails.js";
import { type Outbox, createOutbox } from "./outbox.js";
import { createPairingGuard } from "./pairing-guard.js";
import { reminderTask } from "./reminders.js";
import { RateLimiter } from "./rate-limit.js";
import { apiRoutes } from "./routes/index.js";
import { kioskRoutes } from "./routes/kiosk.js";
import { linkRoutes } from "./routes/links.js";
import { seedSettings } from "./settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";
import {
  STAND_IN_KEY,
  type StandInHrt,
  startStandInHrt,
} from "./test-support/stand-in-hrt.js";
import { type VisitEvent, VisitEvents } from "./visit-events.js";

// A whole visit (brief 3, D80; brief 4, I2), as the runbook's "Trying a
// whole visit" walks it with curl: everything over HTTP, as Caddy passes it
// on, from an empty database to the visitors signed out. An admin syncs
// HRT, makes a site with a button, publishes it and adds a device; the iPad
// pairs, checks in, reads its configuration, searches for the host and
// signs a visitor in with a photo; the host is emailed, with links, and
// claims the visitor by one; the kiosk and the host's dashboard both list
// them; the visitor signs out at the kiosk, and a second visitor is signed
// out from the dashboard. A third leaves at the time the host sets by link,
// and a fourth, of whom the host is reminded, at the site's end of day. The
// pieces are assembled as main.ts assembles them, with the stand-in HRT and
// the in-memory mail transport; the outbox and the minute scheduler's
// sign-outs and reminders are run by hand, and only Date is faked, so the
// day can move on. Every person, site and visitor is invented.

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
  filesDir: mkdtempSync(join(tmpdir(), "nextreception-whole-visit-")),
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};

// Every line logged, to check nothing secret or typed reaches one.
const logLines: string[] = [];
// Every change to a visit the live updates hear of (brief 5, B1).
const visitEvents = new VisitEvents();
const heard: VisitEvent[] = [];
visitEvents.subscribe((event) => heard.push(event));
const logger = createLogger({
  level: "info",
  write: (line) => logLines.push(line),
});

let hrt: StandInHrt;
let testDb: TestDatabase;
let db: Database;
let runner: SyncRunner;
let server: Server;
let base: string;
const transport = new MemoryTransport();
let outbox: Outbox;

// 9:00 am on Monday 14 December 2026 in Brisbane, the site's zone.
const MONDAY_9AM = new Date("2026-12-13T23:00:00Z");

beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: MONDAY_9AM,
    shouldAdvanceTime: true,
  });
  hrt = await startStandInHrt();
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  runner = createSyncRunner({
    db,
    client: createHrtClient({ baseUrl: hrt.url, apiKey: STAND_IN_KEY }),
    logger,
  });
  const branding = { name: "Example Org", logo: null };
  outbox = createOutbox({
    db,
    channels: {
      EMAIL: createEmailChannel({
        transport,
        from: { name: "Example Org", address: "reception@example.org" },
        redirectTo: null,
      }),
    },
    compose: createComposer(db, {
      organisationName: config.organisationName,
      publicOrigin: config.publicOrigin,
    }),
    logger,
  });
  server = createApp(config, {
    logger,
    api: apiRoutes({
      branding,
      db,
      filesDir: config.filesDir,
      hrtSync: runner,
      visitEvents,
    }),
    kiosk: kioskRoutes({
      branding,
      db,
      filesDir: config.filesDir,
      limiter: new RateLimiter(logger),
      pairingGuard: createPairingGuard({ logger }),
      visitEvents,
    }),
    links: linkRoutes({
      db,
      organisationName: config.organisationName,
      logger,
      actions: hostLinkActions({
        db,
        filesDir: config.filesDir,
        visitEvents,
      }),
    }),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await runner.stop();
  await testDb.close();
  await hrt.close();
  rmSync(config.filesDir, { recursive: true, force: true });
  vi.useRealTimers();
});

// A request as Caddy passes it on: with its secret, and nothing else.
async function viaCaddy(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<Response> {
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

// From someone's dashboard, signed in through Caddy's forward auth.
async function staff(
  email: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return viaCaddy(
    method,
    path,
    { "X-User-Email": email, "Sec-Fetch-Site": "same-origin" },
    body,
  );
}

// The JSON of a response that must have this status.
async function answer(response: Response, status = 200): Promise<unknown> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return text === "" ? null : (JSON.parse(text) as unknown);
}

// Sends what's queued, as the outbox's worker would, and gives the emails
// sent since last asked.
async function emailsSent(): Promise<CapturedEmail[]> {
  await outbox.runOnce();
  return transport.sent.splice(0);
}

// The links in an email, by what each does.
async function linksIn(email: CapturedEmail | undefined) {
  const tokens = [
    ...(email?.text ?? "").matchAll(
      /https:\/\/reception\.example\.org\/links\/([A-Za-z0-9_-]{43})/g,
    ),
  ].map((match) => match[1] ?? "");
  const links = new Map<string, string>();
  for (const token of tokens) {
    const { action } = await db.hostLink.findUniqueOrThrow({
      where: { tokenHash: hashLinkToken(token) },
      select: { action: true },
    });
    links.set(action, token);
  }
  return links;
}

// A link's button pressed, from the host's phone: no sign-in, as Caddy lets
// /links/ through without one.
function pressLink(token: string | undefined, form = ""): Promise<Response> {
  return fetch(`${base}/links/${token ?? ""}`, {
    method: "POST",
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
}

const ADMIN = "admin@example.org";
// Alex Example in the stand-in HRT: the host.
const HOST = "alex.example@example.org";

test("a whole visit, from an empty database to the visitor signed out", async () => {
  // 1. The admin syncs HRT: people, departments and locations.
  await answer(await staff(ADMIN, "POST", "/api/hrt-sync"), 202);
  await runner.idle();
  const sync = HrtSyncStatus.parse(
    await answer(await staff(ADMIN, "GET", "/api/hrt-sync")),
  );
  expect(sync.lastRun?.succeeded).toBe(true);

  // 2. A site for the north location, reminding hosts at 4 pm of visitors
  // still signed in, with a button asking the visitor's name, who they're
  // here to see and their photo; then published.
  const { locationsWithoutSite } = SiteList.parse(
    await answer(await staff(ADMIN, "GET", "/api/sites")),
  );
  const north = locationsWithoutSite.find((l) => l.name === "Example North");
  expect(north).toBeDefined();
  const site = Site.parse(
    await answer(
      await staff(ADMIN, "POST", "/api/sites", { locationId: north?.id }),
      201,
    ),
  );
  const settings = Object.fromEntries(
    Object.keys(SiteSettingsInput.shape).map((key) => [
      key,
      (site as Record<string, unknown>)[key],
    ]),
  );
  await answer(
    await staff(ADMIN, "PATCH", `/api/sites/${String(site.id)}`, {
      ...settings,
      signOutReminderAt: "16:00",
    }),
  );
  const question = (type: string, title: string) => ({
    type,
    title,
    placeholder: null,
    required: true,
    isActive: true,
  });
  const button = Button.parse(
    await answer(
      await staff(ADMIN, "POST", `/api/sites/${String(site.id)}/buttons`, {
        type: "CHECK_IN",
        internalName: "Meetings",
        label: "Here for a meeting",
        description: "Meeting someone here",
        iconPreset: null,
        hostScope: "PEOPLE",
        defaultVisitMinutes: null,
        thanksHeader: "Thanks",
        thanksBody: "Take a seat: they're on their way.",
        returningVisitors: false,
        deliveryDirections: null,
        couriers: [],
        recipients: [],
        fields: [
          question("FULL_NAME", "Your full name"),
          question("HOST", "Who are you here to see?"),
          question("PHOTO", "Your photo"),
        ],
      }),
      201,
    ),
  );
  await answer(
    await staff(ADMIN, "POST", `/api/sites/${String(site.id)}/publish`),
  );
  // 3. A device for the site; the iPad pairs with its code.
  const added = DevicePairingCode.parse(
    await answer(
      await staff(ADMIN, "POST", "/api/devices", {
        siteId: site.id,
        name: "Front desk",
      }),
      201,
    ),
  );
  const paired = KioskPairing.parse(
    await answer(
      await viaCaddy(
        "POST",
        "/api/kiosk/pair",
        {},
        { code: added.pairingCode },
      ),
    ),
  );
  expect(paired).toMatchObject({
    deviceName: "Front desk",
    siteName: "Example North",
  });
  const kiosk = (method: string, path: string, body?: unknown) =>
    viaCaddy(
      method,
      `/api/kiosk${path}`,
      {
        Authorization: `Bearer ${paired.token}`,
        "Kiosk-Config-Version": "1",
      },
      body,
    );

  // 4. It checks in, and reads its configuration.
  const checkIn = KioskCheckIn.parse(
    await answer(
      await kiosk("POST", "/check-in", {
        appVersion: "1.0 (1)",
        batteryLevel: 0.8,
        isCharging: true,
      }),
    ),
  );
  expect(checkIn.publishedAt).not.toBeNull();
  const configuration = KioskConfig.parse(
    await answer(await kiosk("GET", "/config")),
  );
  const meeting = configuration.buttons.find((b) => b.id === button.id);
  if (meeting === undefined || meeting.type === "SIGN_OUT") {
    throw new Error("The configuration has no meeting button");
  }
  const fieldOf = (type: string) => {
    const field = meeting.fields.find((f) => f.type === type);
    if (field === undefined) throw new Error(`No ${type} question`);
    return field.id;
  };

  // 5. The visitor searches for who they're here to see (D2).
  const hosts = KioskHostSearch.parse(
    await answer(
      await kiosk("POST", "/hosts/search", {
        buttonId: meeting.id,
        query: "alex",
      }),
    ),
  );
  expect(hosts.results).toEqual([
    {
      kind: "PERSON",
      personId: expect.any(Number) as number,
      name: "Alex Example",
      title: "Technician",
      departmentName: "Operations",
      basedAt: null,
    },
  ]);
  const alex = hosts.results[0];
  if (alex?.kind !== "PERSON") throw new Error("Alex wasn't found");

  // 6. A visitor signs in, with a photo larger than the API keeps.
  const photo = await sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background: { r: 40, g: 90, b: 140 },
    },
  })
    .jpeg()
    .toBuffer();
  const signIn = (name: string, key: string, withPhoto = true) =>
    kiosk("POST", "/sign-in", {
      signInKey: key,
      buttonId: meeting.id,
      answers: [
        { type: "FULL_NAME", fieldId: fieldOf("FULL_NAME"), value: name },
        {
          type: "HOST",
          fieldId: fieldOf("HOST"),
          host: { kind: "PERSON", personId: alex.personId },
        },
        ...(withPhoto
          ? [
              {
                type: "PHOTO",
                fieldId: fieldOf("PHOTO"),
                photo: { kind: "TAKEN", jpeg: photo.toString("base64") },
              },
            ]
          : []),
      ],
    });
  // The photo is required: without it, nothing is saved.
  await answer(
    await signIn("Morgan Visitor", "whole-visit-key-0001", false),
    400,
  );
  const signedIn = KioskSignIn.parse(
    await answer(await signIn("Morgan Visitor", "whole-visit-key-0001"), 201),
  );
  expect(signedIn.hostName).toBe("Alex Example");
  expect(signedIn.toldFirstName).toBe("Alex");

  // 7. Alex is emailed, with a link for each thing they can do, and claims
  // the visitor by one.
  const [arrival, ...others] = await emailsSent();
  expect(others).toEqual([]);
  expect(arrival?.to).toBe(HOST);
  expect(arrival?.subject).toContain("has arrived at Example North");
  const morganLinks = await linksIn(arrival);
  expect([...morganLinks.keys()].sort()).toEqual([
    "CLAIM",
    "MARK_AWAY",
    "SET_WINDOW",
    "SIGN_OUT",
  ]);
  const claim = await pressLink(morganLinks.get("CLAIM"));
  expect(claim.status).toBe(200);
  expect(await claim.text()).toContain("You&#39;ve claimed this visitor");

  // 8. The kiosk's sign-out screen lists them, by short name.
  const onSite = KioskSignedInList.parse(
    await answer(await kiosk("GET", "/signed-in")),
  );
  expect(onSite.visitors).toMatchObject([
    {
      visitId: signedIn.visitId,
      shortName: "Morgan V.",
      hostName: "Alex E.",
      buttonLabel: "Here for a meeting",
    },
  ]);

  // 9. The host sees them in the dashboard, claimed, with the photo,
  // resized.
  const visitPath = `/api/visits/${String(signedIn.visitId)}`;
  const today = VisitList.parse(
    await answer(
      await staff(HOST, "GET", `/api/visits?siteId=${String(site.id)}`),
    ),
  );
  expect(today.visits.map((v) => v.id)).toEqual([signedIn.visitId]);
  expect(
    VisitDetail.parse(await answer(await staff(HOST, "GET", visitPath))),
  ).toMatchObject({
    visitorName: "Morgan Visitor",
    hostName: "Alex Example",
    status: "SIGNED_IN",
    claimedByName: "Alex Example",
    hasPhoto: true,
    canAct: true,
  });
  const stored = await staff(HOST, "GET", `${visitPath}/photo`);
  expect(stored.status).toBe(200);
  expect(stored.headers.get("content-type")).toBe("image/jpeg");
  const kept = await sharp(Buffer.from(await stored.arrayBuffer())).metadata();
  expect(Math.max(kept.width, kept.height)).toBeLessThanOrEqual(800);
  // Someone with no part in the visit sees nothing of it.
  expect(
    (await staff("samuel.sample@example.org", "GET", visitPath)).status,
  ).toBe(404);

  // 10. The visitor signs out at the kiosk; the list empties, and the
  // dashboard shows how and by which device.
  expect(
    KioskSignOut.parse(
      await answer(
        await kiosk("POST", "/sign-out", { visitId: signedIn.visitId }),
      ),
    ),
  ).toEqual({ shortName: "Morgan V.", alreadySignedOut: false });
  expect(
    KioskSignedInList.parse(await answer(await kiosk("GET", "/signed-in")))
      .visitors,
  ).toEqual([]);
  expect(
    VisitDetail.parse(await answer(await staff(HOST, "GET", visitPath))),
  ).toMatchObject({
    status: "SIGNED_OUT",
    signOutMethod: "KIOSK",
    signedOutBy: "Front desk",
  });

  // 11. A second visitor, who leaves without signing out: the host signs
  // them out from the dashboard instead.
  const second = KioskSignIn.parse(
    await answer(await signIn("Riley Guest", "whole-visit-key-0002"), 201),
  );
  const signedOut = VisitSignOut.parse(
    await answer(
      await staff(
        HOST,
        "POST",
        `/api/visits/${String(second.visitId)}/sign-out`,
      ),
    ),
  );
  expect(signedOut).toMatchObject({
    alreadySignedOut: false,
    visit: {
      status: "SIGNED_OUT",
      signOutMethod: "DASHBOARD",
      signedOutBy: HOST,
    },
  });
  expect(
    KioskSignedInList.parse(await answer(await kiosk("GET", "/signed-in")))
      .visitors,
  ).toEqual([]);

  expect((await emailsSent()).map((email) => email.to)).toEqual([HOST]);

  // 12. A third visitor: Alex sets when they'll leave by the email's link,
  // 11:00, and at 11:00 the minute scheduler signs them out.
  const third = KioskSignIn.parse(
    await answer(await signIn("Jordan Caller", "whole-visit-key-0003"), 201),
  );
  const jordanLinks = await linksIn((await emailsSent())[0]);
  const setWindow = await pressLink(
    jordanLinks.get("SET_WINDOW"),
    "until=11%3A00",
  );
  expect(setWindow.status).toBe(200);
  expect(await setWindow.text()).toContain(
    "Jordan Caller is expected to leave at 11:00 am AEST",
  );
  const signOutsDue = autoSignOutTask(db, logger, visitEvents);
  const eleven = new Date("2026-12-14T01:00:00Z");
  vi.setSystemTime(eleven);
  await signOutsDue.run(new Date());
  const thirdPath = `/api/visits/${String(third.visitId)}`;
  expect(
    VisitDetail.parse(await answer(await staff(HOST, "GET", thirdPath))),
  ).toMatchObject({
    status: "SIGNED_OUT",
    signOutMethod: "VISIT_WINDOW",
    signedOutAt: eleven.toISOString(),
  });

  // 13. A fourth, who nobody signs out: at 4 pm Alex is reminded of them,
  // and they go at the site's end of day (23:59 unless changed), when the
  // scheduler next runs.
  const fourth = KioskSignIn.parse(
    await answer(await signIn("Casey Late", "whole-visit-key-0004"), 201),
  );
  await emailsSent();
  vi.setSystemTime(new Date("2026-12-14T06:00:30Z"));
  await reminderTask(db, logger, () => undefined).run(new Date());
  const reminders = await emailsSent();
  expect(reminders.map((email) => [email.to, email.subject])).toEqual([
    [HOST, "Casey Late is still signed in at Example North"],
  ]);
  const caseyLinks = await linksIn(reminders[0]);
  expect([...caseyLinks.keys()].sort()).toEqual(["SET_WINDOW", "SIGN_OUT"]);
  vi.setSystemTime(new Date("2026-12-14T14:00:30Z"));
  await signOutsDue.run(new Date());
  expect(
    VisitDetail.parse(
      await answer(
        await staff(HOST, "GET", `/api/visits/${String(fourth.visitId)}`),
      ),
    ),
  ).toMatchObject({
    status: "SIGNED_OUT",
    signOutMethod: "END_OF_DAY",
    signedOutAt: "2026-12-14T13:59:00.000Z",
  });
  expect(
    KioskSignedInList.parse(await answer(await kiosk("GET", "/signed-in")))
      .visitors,
  ).toEqual([]);

  // Nothing the visitors typed, nor the token, code or links, reached the
  // log.
  const log = logLines.join("\n");
  for (const secret of [
    "Morgan",
    "Riley",
    "Jordan",
    "Casey",
    paired.token,
    added.pairingCode,
    ...morganLinks.values(),
    ...jordanLinks.values(),
    ...caseyLinks.values(),
  ]) {
    expect(log).not.toContain(secret);
  }

  // The live updates heard of every change, in order, once each, and of
  // nothing else: ids and what happened only.
  const at = site.id;
  expect(heard).toEqual([
    { visitId: signedIn.visitId, siteId: at, change: "SIGNED_IN" },
    { visitId: signedIn.visitId, siteId: at, change: "CLAIMED" },
    { visitId: signedIn.visitId, siteId: at, change: "SIGNED_OUT" },
    { visitId: second.visitId, siteId: at, change: "SIGNED_IN" },
    { visitId: second.visitId, siteId: at, change: "SIGNED_OUT" },
    { visitId: third.visitId, siteId: at, change: "SIGNED_IN" },
    { visitId: third.visitId, siteId: at, change: "WINDOW_SET" },
    { visitId: third.visitId, siteId: at, change: "SIGNED_OUT" },
    { visitId: fourth.visitId, siteId: at, change: "SIGNED_IN" },
    { visitId: fourth.visitId, siteId: at, change: "SIGNED_OUT" },
  ]);
});
