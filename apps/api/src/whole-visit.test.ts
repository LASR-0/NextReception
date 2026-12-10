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
  VisitDetail,
  VisitList,
  VisitSignOut,
} from "@nextreception/contract";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "./app.js";
import type { Config } from "./config.js";
import type { Database } from "./db.js";
import { createHrtClient } from "./hrt/client.js";
import { type SyncRunner, createSyncRunner } from "./hrt/runner.js";
import { createLogger } from "./logger.js";
import { createPairingGuard } from "./pairing-guard.js";
import { RateLimiter } from "./rate-limit.js";
import { apiRoutes } from "./routes/index.js";
import { kioskRoutes } from "./routes/kiosk.js";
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

// A whole visit (brief 3, D80), as the runbook's "Trying a whole visit"
// walks it with curl: everything over HTTP, as Caddy passes it on, from an
// empty database to a visitor signed out. An admin syncs HRT, makes a site
// with a button, publishes it and adds a device; the iPad pairs, checks
// in, reads its configuration, searches for the host and signs a visitor
// in with a photo; the kiosk and the host's dashboard both list them; the
// visitor signs out at the kiosk, and a second visitor is signed out from
// the dashboard. The pieces are assembled as main.ts assembles them, with
// the stand-in HRT. Every person, site and visitor is invented.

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
  dashboardDir: null,
  filesDir: mkdtempSync(join(tmpdir(), "nextreception-whole-visit-")),
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};

// Every line logged, to check nothing secret or typed reaches one.
const logLines: string[] = [];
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

beforeAll(async () => {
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
  server = createApp(config, {
    logger,
    api: apiRoutes({
      branding,
      db,
      filesDir: config.filesDir,
      hrtSync: runner,
    }),
    kiosk: kioskRoutes({
      branding,
      db,
      filesDir: config.filesDir,
      limiter: new RateLimiter(logger),
      pairingGuard: createPairingGuard({ logger }),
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

  // 2. A site for the north location, with a button asking the visitor's
  // name, who they're here to see and their photo; then published.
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

  // 7. The kiosk's sign-out screen lists them, by short name.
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

  // 8. The host sees them in the dashboard, with the photo, resized.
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

  // 9. The visitor signs out at the kiosk; the list empties, and the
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

  // 10. A second visitor, who leaves without signing out: the host signs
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

  // Nothing the visitors typed, nor the token or code, reached the log.
  const log = logLines.join("\n");
  for (const secret of ["Morgan", "Riley", paired.token, added.pairingCode]) {
    expect(log).not.toContain(secret);
  }
});
