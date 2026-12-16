import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  DeviceList,
  DevicePairingCode,
  ErrorResponse,
  KioskCheckIn,
  KioskConfig,
  KioskPairing,
} from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { hashSecret } from "../devices.js";
import { NO_TOKEN, NOT_PAIRED } from "../kiosk-auth.js";
import { createLogger } from "../logger.js";
import {
  PAIRING_GUESS_WINDOW_MS,
  PAIRING_GUESSES,
  createPairingGuard,
} from "../pairing-guard.js";
import { KIOSK_LIMITS, RateLimiter } from "../rate-limit.js";
import { seedSettings } from "../settings.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";
import { kioskRoutes } from "./kiosk.js";

// Pairing and the device token on /api/kiosk (brief 3, C3), through the
// whole app, as an iPad reaches it through Caddy. Devices are added through
// the admin routes, as an admin would. Every site and device is invented.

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
// Every line logged, to check no code or token reaches one.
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
// The organisation's logo, as an invented one.
const branding = {
  name: "Example Org",
  logo: {
    bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    contentType: "image/svg+xml" as const,
    version: "abc123",
  },
};
// The guard's clock, which the guessing tests move on.
let guardNow = 1_000_000;
const limiter = new RateLimiter(logger);

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
let siteId: number;

// HRT adds a department with a manager based at the site, so the kiosk
// shows it (D84).
async function hrtAddsDepartment(hrtId: number, name: string) {
  const syncedAt = new Date();
  const { locationId } = await db.site.findUniqueOrThrow({
    where: { id: siteId },
  });
  const department = await db.department.create({
    data: { hrtId, name, level: 1, isActive: true, syncedAt },
  });
  const manager = await db.person.create({
    data: {
      hrtId,
      firstName: "Example",
      lastName: "Manager",
      legalFirstName: "Example",
      legalLastName: "Manager",
      title: "Manager",
      departmentId: department.id,
      locationId,
      isActive: true,
      derivedEmail: `manager${String(hrtId)}@example.org`,
      syncedAt,
    },
  });
  await db.departmentManager.create({
    data: { departmentId: department.id, personId: manager.id, syncedAt },
  });
}

// The organisation's colours (D120), invented: the kiosk and the admins'
// preview both get them.
const theme = {
  css: "/* the dashboard's */\n",
  version: "theme1",
  colours: {
    light: { "fgColor-accent": "#7a3e9d" },
    dark: { "fgColor-accent": "#c08ee0" },
  },
};

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const location = await db.location.create({
    data: {
      hrtId: 1,
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt: new Date("2026-12-01T00:00:00Z"),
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
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    theme,
    db,
    hrtSync: noSync,
  });
  const kiosk = kioskRoutes({
    branding,
    theme,
    db,
    filesDir: config.filesDir,
    limiter,
    pairingGuard: createPairingGuard({ logger, now: () => guardNow }),
  });
  server = createApp(config, { logger, api, kiosk }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
});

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

// From an admin's dashboard.
const asAdmin = (method: string, path: string, body?: unknown) =>
  viaCaddy(method, path, {
    body,
    headers: {
      "X-User-Email": "admin@example.org",
      "Sec-Fetch-Site": "same-origin",
    },
  });

// From an iPad: a code to pair, or its token on any other route.
const pair = (code: unknown) =>
  viaCaddy("POST", "/api/kiosk/pair", { body: { code } });
const withToken = (token: string, path = "/api/kiosk/anything") =>
  viaCaddy("GET", path, { headers: { Authorization: `Bearer ${token}` } });

const errorOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error;

async function addDevice(name: string) {
  const response = await asAdmin("POST", "/api/devices", { siteId, name });
  expect(response.status).toBe(201);
  return DevicePairingCode.parse(await response.json());
}

async function paired(name: string) {
  const added = await addDevice(name);
  const response = await pair(added.pairingCode);
  expect(response.status).toBe(200);
  return { ...added, ...KioskPairing.parse(await response.json()) };
}

// A code no device is waiting on.
async function unusedCode() {
  for (;;) {
    const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
    const taken = await db.device.findUnique({
      where: { pairingCodeHash: hashSecret(code) },
    });
    if (taken === null) return code;
  }
}

describe("POST /api/kiosk/pair", () => {
  test("gives the iPad a token for the device, keeping only its hash", async () => {
    const added = await addDevice("Front desk");
    // What an earlier iPad reported, which a new pairing clears.
    await db.device.update({
      where: { id: added.device.id },
      data: {
        lastSeenAt: new Date(),
        appVersion: "0.9 (1)",
        batteryLevel: 0.2,
        isCharging: false,
      },
    });
    const response = await pair(added.pairingCode);
    expect(response.status).toBe(200);
    const pairing = KioskPairing.parse(await response.json());
    expect(pairing).toEqual({
      token: pairing.token,
      deviceName: "Front desk",
      siteName: "Example North",
    });

    const stored = await db.device.findUniqueOrThrow({
      where: { id: added.device.id },
    });
    expect(stored).toMatchObject({
      tokenHash: hashSecret(pairing.token),
      pairingCodeHash: null,
      pairingExpiresAt: null,
      lastSeenAt: null,
      appVersion: null,
      batteryLevel: null,
      isCharging: null,
    });
    expect(stored.pairedAt).not.toBeNull();
    expect(JSON.stringify(stored)).not.toContain(pairing.token);

    const audit = await db.auditEvent.findFirstOrThrow({
      orderBy: { id: "desc" },
    });
    expect(audit).toMatchObject({
      actor: `device:${String(added.device.id)}`,
      action: "device.paired",
      entity: "Device",
      entityId: String(added.device.id),
      summary: 'Device "Front desk" paired with an iPad',
      details: { siteId },
    });
    expect(JSON.stringify(audit)).not.toContain(pairing.token);
    const logs = logLines.join("\n");
    expect(logs).not.toContain(pairing.token);
    expect(logs).not.toContain(added.pairingCode);

    // The admin's list shows it paired.
    const list = (await (await asAdmin("GET", "/api/devices")).json()) as {
      devices: { id: number; pairing: string }[];
    };
    expect(
      list.devices.find((device) => device.id === added.device.id)?.pairing,
    ).toBe("PAIRED");
  });

  test("works once: the same code again is refused", async () => {
    const { pairingCode } = await paired("Used once");
    const again = await pair(pairingCode);
    expect(again.status).toBe(400);
    expect(await errorOf(again)).toMatchObject({
      code: "bad_request",
      details: [{ path: "code", rule: "pairing_code_not_valid" }],
    });
  });

  test("refuses an expired code, and leaves the device unpaired", async () => {
    const added = await addDevice("Too late");
    await db.device.update({
      where: { id: added.device.id },
      data: { pairingExpiresAt: new Date(Date.now() - 1000) },
    });
    const response = await pair(added.pairingCode);
    expect(response.status).toBe(400);
    expect(
      (await db.device.findUniqueOrThrow({ where: { id: added.device.id } }))
        .tokenHash,
    ).toBeNull();
  });

  test("pairs one iPad when two send the same code at once", async () => {
    const added = await addDevice("Raced");
    const responses = await Promise.all([
      pair(added.pairingCode),
      pair(added.pairingCode),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
  });

  test("refuses a code that isn't six digits, without counting it as a guess", async () => {
    for (const code of ["12345", "1234567", "abcdef", 123456, ""]) {
      const response = await pair(code);
      expect(response.status).toBe(400);
      expect((await errorOf(response)).details?.[0]?.path).toBe("code");
    }
    // Far more than the limit, and pairing still works.
    for (let i = 0; i < PAIRING_GUESSES; i += 1) await pair("1");
    await paired("After the typos");
  });

  test("needs no sign-in and no CSRF header, and ignores identity headers", async () => {
    const added = await addDevice("Plain request");
    const response = await viaCaddy("POST", "/api/kiosk/pair", {
      body: { code: added.pairingCode },
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    expect(response.status).toBe(200);
  });
});

describe("the device token", () => {
  test("lets a paired iPad through to the kiosk routes", async () => {
    const { token } = await paired("Through");
    // Past the check: nothing is mounted at this path yet.
    const response = await withToken(token);
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe("not_found");
  });

  test.each([
    ["no Authorization header", {}, NO_TOKEN],
    ["a blank one", { Authorization: "  " }, NO_TOKEN],
    ["another scheme", { Authorization: "Basic abc" }, NOT_PAIRED],
    ["a malformed token", { Authorization: "Bearer short" }, NOT_PAIRED],
    [
      "a well-formed token nothing has",
      { Authorization: `Bearer ${"A".repeat(43)}` },
      NOT_PAIRED,
    ],
  ])("is refused with %s", async (_case, headers, message) => {
    const response = await viaCaddy("GET", "/api/kiosk/anything", { headers });
    expect(response.status).toBe(401);
    expect(await errorOf(response)).toMatchObject({
      code: "unauthenticated",
      message,
    });
  });

  test("is refused on the next request once the device is unpaired", async () => {
    const { token, device } = await paired("Unpaired later");
    expect((await withToken(token)).status).toBe(404);
    const unpair = await asAdmin(
      "POST",
      `/api/devices/${String(device.id)}/unpair`,
    );
    expect(unpair.status).toBe(200);
    expect((await withToken(token)).status).toBe(401);
  });

  test("pairing again gives the same device a new token, and stops the old one", async () => {
    const first = await paired("Paired twice");
    const again = DevicePairingCode.parse(
      await (
        await asAdmin(
          "POST",
          `/api/devices/${String(first.device.id)}/pair-again`,
        )
      ).json(),
    );
    expect((await withToken(first.token)).status).toBe(401);
    const response = await pair(again.pairingCode);
    const second = KioskPairing.parse(await response.json());
    expect(second.token).not.toBe(first.token);
    expect((await withToken(second.token)).status).toBe(404);
    expect((await withToken(first.token)).status).toBe(401);
    expect(
      (
        await db.device.findUniqueOrThrow({
          where: { tokenHash: hashSecret(second.token) },
        })
      ).id,
    ).toBe(first.device.id);
  });

  test("isn't accepted by dashboard routes", async () => {
    const { token } = await paired("Not staff");
    const response = await viaCaddy("GET", "/api/devices", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(401);
  });

  test("is the only thing kiosk routes accept: a staff sign-in isn't", async () => {
    const response = await viaCaddy("GET", "/api/kiosk/anything", {
      headers: {
        "X-User-Email": "admin@example.org",
        "Sec-Fetch-Site": "same-origin",
      },
    });
    expect(response.status).toBe(401);
    expect((await errorOf(response)).message).toBe(NO_TOKEN);
  });

  test("still needs Caddy's secret", async () => {
    const { token } = await paired("Behind Caddy");
    const response = await fetch(`${base}/api/kiosk/anything`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(403);
  });

  test("counts each request against the device's rate limit (D72)", async () => {
    const { token, device } = await paired("Busy");
    for (let i = 0; i < KIOSK_LIMITS.kiosk.limit; i += 1) {
      limiter.take(KIOSK_LIMITS.kiosk, String(device.id));
    }
    const response = await withToken(token);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).not.toBeNull();
    // Another device has its own allowance.
    expect((await withToken((await paired("Quiet")).token)).status).toBe(404);
  });
});

describe("POST /api/kiosk/check-in", () => {
  const checkIn = (
    token: string,
    body: unknown,
    headers: Record<string, string> = { "Kiosk-Config-Version": "1" },
  ) =>
    viaCaddy("POST", "/api/kiosk/check-in", {
      body,
      headers: { Authorization: `Bearer ${token}`, ...headers },
    });
  const answerTo = async (token: string) =>
    KioskCheckIn.parse(await (await checkIn(token, report)).json());
  const report = {
    appVersion: "1.0 (14)",
    batteryLevel: 0.86,
    isCharging: true,
  };

  test("records what the iPad reports, so the device shows online, with no audit event", async () => {
    const { token, device } = await paired("Checks in");
    const events = await db.auditEvent.count();
    const before = Date.now();
    const response = await checkIn(token, report);
    expect(response.status).toBe(200);
    expect(KioskCheckIn.parse(await response.json())).toEqual({
      publishedAt: null,
      configFingerprint: null,
    });
    const stored = await db.device.findUniqueOrThrow({
      where: { id: device.id },
    });
    expect(stored).toMatchObject({
      appVersion: "1.0 (14)",
      batteryLevel: 0.86,
      isCharging: true,
    });
    expect(stored.lastSeenAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(await db.auditEvent.count()).toBe(events);

    const list = DeviceList.parse(
      await (await asAdmin("GET", "/api/devices")).json(),
    );
    expect(list.devices.find(({ id }) => id === device.id)).toMatchObject({
      pairing: "PAIRED",
      isOnline: true,
      appVersion: "1.0 (14)",
      batteryLevel: 0.86,
      isCharging: true,
    });
  });

  test("takes a battery iOS can't read", async () => {
    const { token } = await paired("Unknown battery");
    const response = await checkIn(token, {
      appVersion: "1.0 (14)",
      batteryLevel: null,
      isCharging: null,
    });
    expect(response.status).toBe(200);
  });

  test("answers with its own site's publishing, and a fingerprint that changes with what the kiosk shows (D81)", async () => {
    const { token } = await paired("Published site");
    expect(
      (await asAdmin("POST", `/api/sites/${String(siteId)}/publish`)).status,
    ).toBe(200);
    const published = await db.publishedSiteSetup.findUniqueOrThrow({
      where: { siteId },
    });
    const first = await answerTo(token);
    expect(first.publishedAt).toBe(published.publishedAt.toISOString());
    expect(first.configFingerprint).toMatch(/^[A-Za-z0-9_-]{22}$/);
    // The same configuration, the same fingerprint.
    expect(await answerTo(token)).toEqual(first);

    // HRT adds a department: the kiosk shows it with no publish.
    await hrtAddsDepartment(500, "Example Department");
    const synced = await answerTo(token);
    expect(synced.publishedAt).toBe(first.publishedAt);
    expect(synced.configFingerprint).not.toBe(first.configFingerprint);

    // An admin's change counts once it's published, not before.
    await asAdmin("PATCH", `/api/sites/${String(siteId)}`, {
      welcomeText: "Welcome to Example North",
    });
    expect((await answerTo(token)).configFingerprint).toBe(
      synced.configFingerprint,
    );
    await asAdmin("POST", `/api/sites/${String(siteId)}/publish`);
    const republished = await answerTo(token);
    expect(republished.publishedAt).not.toBe(first.publishedAt);
    expect(republished.configFingerprint).not.toBe(synced.configFingerprint);

    // Another site's publishing isn't this device's business.
    const otherLocation = await db.location.create({
      data: {
        hrtId: 2,
        name: "Example South",
        state: "WA",
        timezone: "Australia/Perth",
        isActive: true,
        syncedAt: new Date("2026-12-01T00:00:00Z"),
      },
    });
    const other = await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: otherLocation.id,
        displayName: "Example South",
        timezone: "Australia/Perth",
      },
    });
    const elsewhere = DevicePairingCode.parse(
      await (
        await asAdmin("POST", "/api/devices", {
          siteId: other.id,
          name: "South desk",
        })
      ).json(),
    );
    const southToken = KioskPairing.parse(
      await (await pair(elsewhere.pairingCode)).json(),
    ).token;
    expect(await answerTo(southToken)).toEqual({
      publishedAt: null,
      configFingerprint: null,
    });
  });

  test.each([
    ["no version header", {}],
    ["version 0", { "Kiosk-Config-Version": "0" }],
    ["a version newer than the server's", { "Kiosk-Config-Version": "2" }],
    ["a version that isn't a number", { "Kiosk-Config-Version": "one" }],
  ])("refuses %s, recording nothing", async (_case, headers) => {
    const { token, device } = await paired("No version");
    const response = await checkIn(token, report, headers);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details).toEqual([
      { path: "Kiosk-Config-Version", rule: "config_version" },
    ]);
    expect(
      (await db.device.findUniqueOrThrow({ where: { id: device.id } }))
        .lastSeenAt,
    ).toBeNull();
  });

  test.each([
    ["no app version", { batteryLevel: 0.5, isCharging: false }],
    ["a blank app version", { ...report, appVersion: "  " }],
    ["a long app version", { ...report, appVersion: "1".repeat(41) }],
    ["a battery over 1", { ...report, batteryLevel: 1.5 }],
    ["iOS's -1 for unknown", { ...report, batteryLevel: -1 }],
    ["a field it doesn't take", { ...report, siteId: 99 }],
  ])("refuses %s, recording nothing", async (_case, body) => {
    const { token, device } = await paired("Bad report");
    const response = await checkIn(token, body);
    expect(response.status).toBe(400);
    expect(
      (await db.device.findUniqueOrThrow({ where: { id: device.id } }))
        .lastSeenAt,
    ).toBeNull();
  });

  test("is refused once the device is unpaired", async () => {
    const { token, device } = await paired("Stops checking in");
    await asAdmin("POST", `/api/devices/${String(device.id)}/unpair`);
    const response = await checkIn(token, report);
    expect(response.status).toBe(401);
    expect((await errorOf(response)).message).toBe(NOT_PAIRED);
  });
});

describe("GET /api/kiosk/config and /api/kiosk/logo", () => {
  const getConfig = (
    token: string,
    headers: Record<string, string> = { "Kiosk-Config-Version": "1" },
  ) =>
    viaCaddy("GET", "/api/kiosk/config", {
      headers: { Authorization: `Bearer ${token}`, ...headers },
    });

  test("gives the published configuration, with the check-in's fingerprint as its ETag", async () => {
    const { token } = await paired("Reads its setup");
    await asAdmin("POST", `/api/sites/${String(siteId)}/publish`);
    const response = await getConfig(token);
    expect(response.status).toBe(200);
    const config = KioskConfig.parse(await response.json());
    expect(config.site.displayName).toBe("Example North");
    // The kiosk's own logo route, not the dashboard's.
    expect(config.site.logoUrl).toBe("/api/kiosk/logo?v=abc123");
    expect(config.theme).toEqual(theme.colours);
    // What the admins' preview of the published setup shows, for the
    // dashboard's logo URL.
    const preview = KioskConfig.parse(
      await (
        await asAdmin(
          "GET",
          `/api/sites/${String(siteId)}/kiosk-config?source=published`,
        )
      ).json(),
    );
    expect(config).toEqual({
      ...preview,
      site: { ...preview.site, logoUrl: "/api/kiosk/logo?v=abc123" },
    });

    const checkIn = KioskCheckIn.parse(
      await (
        await viaCaddy("POST", "/api/kiosk/check-in", {
          body: { appVersion: "1.0 (14)", batteryLevel: 1, isCharging: true },
          headers: {
            Authorization: `Bearer ${token}`,
            "Kiosk-Config-Version": "1",
          },
        })
      ).json(),
    );
    expect(response.headers.get("etag")).toBe(
      `"${checkIn.configFingerprint ?? ""}"`,
    );
  });

  test("answers 304 when the kiosk already has it, and 200 once it changes", async () => {
    const { token } = await paired("Asks if changed");
    await asAdmin("POST", `/api/sites/${String(siteId)}/publish`);
    const etag = (await getConfig(token)).headers.get("etag") ?? "";
    const same = await getConfig(token, {
      "Kiosk-Config-Version": "1",
      "If-None-Match": etag,
    });
    expect(same.status).toBe(304);
    // The iPad sends the bare fingerprint (its client percent-encodes
    // quotes), which counts the same.
    const bare = await getConfig(token, {
      "Kiosk-Config-Version": "1",
      "If-None-Match": etag.slice(1, -1),
    });
    expect(bare.status).toBe(304);
    await hrtAddsDepartment(600, "Another Example Department");
    const changed = await getConfig(token, {
      "Kiosk-Config-Version": "1",
      "If-None-Match": etag,
    });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
  });

  test("is a 404 for a site not yet published, and only ever its own site's", async () => {
    const location = await db.location.create({
      data: {
        hrtId: 3,
        name: "Example East",
        state: "QLD",
        timezone: "Australia/Brisbane",
        isActive: true,
        syncedAt: new Date("2026-12-01T00:00:00Z"),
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
    const added = DevicePairingCode.parse(
      await (
        await asAdmin("POST", "/api/devices", {
          siteId: east.id,
          name: "East desk",
        })
      ).json(),
    );
    const { token } = KioskPairing.parse(
      await (await pair(added.pairingCode)).json(),
    );
    const response = await getConfig(token);
    expect(response.status).toBe(404);
    expect((await errorOf(response)).message).toMatch(/published/);
  });

  test("needs the version header", async () => {
    const { token } = await paired("No header");
    const response = await getConfig(token, {});
    expect(response.status).toBe(400);
  });

  test("serves the logo to a paired iPad, and to nothing else", async () => {
    const { token } = await paired("Shows the logo");
    const response = await withToken(token, "/api/kiosk/logo");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^image\/svg\+xml/);
    expect(await response.text()).toBe(branding.logo.bytes.toString());
    expect((await viaCaddy("GET", "/api/kiosk/logo", {})).status).toBe(401);
  });
});

// Last, as it stops all pairing; it moves the guard's clock on after.
describe("the limit on wrong codes (D71)", () => {
  test("ten wrong codes stop all pairing, a right code included, until they pass", async () => {
    const waiting = await addDevice("Waits out the limit");
    // The wrong codes the tests above sent have passed.
    guardNow += PAIRING_GUESS_WINDOW_MS;
    for (let i = 0; i < PAIRING_GUESSES; i += 1) {
      const response = await pair(await unusedCode());
      expect(response.status).toBe(400);
    }
    const alerts = logLines.filter((line) => line.includes("pairing_locked"));
    expect(alerts).toHaveLength(1);
    expect(JSON.parse(alerts[0] ?? "{}")).toMatchObject({
      level: "error",
      alert: "pairing_locked",
    });

    const refused = await pair(waiting.pairingCode);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBe(
      PAIRING_GUESS_WINDOW_MS / 1000,
    );
    expect((await errorOf(refused)).message).toMatch(/too many wrong codes/);
    // The code wasn't used up while pairing was stopped.
    expect(
      (await db.device.findUniqueOrThrow({ where: { id: waiting.device.id } }))
        .pairingCodeHash,
    ).toBe(hashSecret(waiting.pairingCode));

    guardNow += PAIRING_GUESS_WINDOW_MS;
    expect((await pair(waiting.pairingCode)).status).toBe(200);
  });
});
