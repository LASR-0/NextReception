import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Device,
  DeviceList,
  DevicePairingCode,
  ErrorResponse,
} from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { hashSecret, PAIRING_CODE_MINUTES } from "../devices.js";
import { createLogger } from "../logger.js";
import { seedSettings, writeSetting } from "../settings.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// The device routes (brief 3, C2) through the whole app, as a browser
// reaches them through Caddy. Every site and device here is invented.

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
// Every line logged, to check no pairing code reaches one.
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
let northId: number;
let southId: number;

let nextHrtId = 100;
async function addSite(name: string, timezone = "Australia/Brisbane") {
  const location = await db.location.create({
    data: {
      hrtId: (nextHrtId += 1),
      name,
      state: "QLD",
      timezone,
      isActive: true,
      syncedAt: new Date("2026-12-01T00:00:00Z"),
    },
  });
  const site = await db.site.create({
    data: {
      ...NEW_SITE_DEFAULTS,
      locationId: location.id,
      displayName: name,
      timezone,
    },
  });
  return site.id;
}

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  // Made in this order so the list's order by name is a real sort.
  southId = await addSite("Example South", "Australia/Perth");
  northId = await addSite("Example North");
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

// A request as Caddy passes it on, from this person's dashboard.
const request = (
  method: string,
  path: string,
  body?: unknown,
  { email = "admin@example.org" }: { email?: string } = {},
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const errorOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error;

async function add(name: string, siteId = northId) {
  const response = await request("POST", "/api/devices", { siteId, name });
  expect(response.status).toBe(201);
  return DevicePairingCode.parse(await response.json());
}

const row = (id: number) => db.device.findUniqueOrThrow({ where: { id } });
const lastAudit = () =>
  db.auditEvent.findFirstOrThrow({ orderBy: { id: "desc" } });

// As an iPad will have paired (C3): a token, and no code.
const markPaired = (id: number, token: string, lastSeenAt: Date | null) =>
  db.device.update({
    where: { id },
    data: {
      tokenHash: hashSecret(token),
      pairingCodeHash: null,
      pairingExpiresAt: null,
      pairedAt: new Date("2026-12-01T00:00:00Z"),
      lastSeenAt,
      batteryLevel: 0.5,
      isCharging: true,
      appVersion: "1.0 (1)",
    },
  });

// What a refused change must leave: no device or audit event added or
// changed.
async function nothingSaved(change: () => Promise<Response>) {
  const before = [
    await db.device.findMany({ orderBy: { id: "asc" } }),
    await db.auditEvent.count(),
  ];
  const response = await change();
  expect([
    await db.device.findMany({ orderBy: { id: "asc" } }),
    await db.auditEvent.count(),
  ]).toEqual(before);
  return response;
}

describe("POST /api/devices", () => {
  test("adds a device with a code that works for 10 minutes, keeping only its hash", async () => {
    const before = Date.now();
    const added = await add("Front desk");
    const expires = Date.parse(added.pairingExpiresAt);
    expect(expires - before).toBeGreaterThanOrEqual(
      PAIRING_CODE_MINUTES * 60_000,
    );
    expect(expires - Date.now()).toBeLessThanOrEqual(
      PAIRING_CODE_MINUTES * 60_000,
    );
    expect(added.device).toMatchObject({
      name: "Front desk",
      site: {
        id: northId,
        displayName: "Example North",
        timezone: "Australia/Brisbane",
      },
      pairing: "CODE_WAITING",
      pairingExpiresAt: added.pairingExpiresAt,
      pairedAt: null,
      revokedAt: null,
      isOnline: false,
      lastSeenAt: null,
      batteryLevel: null,
    });

    const stored = await row(added.device.id);
    expect(stored.pairingCodeHash).toBe(hashSecret(added.pairingCode));
    expect(stored.tokenHash).toBeNull();
    expect(JSON.stringify(stored)).not.toContain(added.pairingCode);

    const audit = await lastAudit();
    expect(audit).toMatchObject({
      actor: "admin@example.org",
      action: "device.added",
      entity: "Device",
      entityId: String(added.device.id),
      summary: 'Device "Front desk" added to site "Example North"',
      details: { siteId: northId },
    });
    expect(JSON.stringify(audit)).not.toContain(added.pairingCode);
    expect(logLines.join("\n")).not.toContain(added.pairingCode);
  });

  test("gives each device its own code", async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      codes.add((await add(`Spare ${String(i)}`)).pairingCode);
    }
    expect(codes.size).toBe(5);
  });

  test("clears codes that have expired, so their numbers can be used again", async () => {
    const stale = await add("Stale");
    await db.device.update({
      where: { id: stale.device.id },
      data: { pairingExpiresAt: new Date(Date.now() - 1000) },
    });
    await add("Fresh");
    expect(await row(stale.device.id)).toMatchObject({
      pairingCodeHash: null,
      pairingExpiresAt: null,
    });
  });

  test("refuses a site that doesn't exist, saving nothing", async () => {
    const response = await nothingSaved(() =>
      request("POST", "/api/devices", { siteId: 999_999, name: "Nowhere" }),
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details).toEqual([
      { path: "siteId", rule: "site_not_found" },
    ]);
  });

  test("refuses a name that's empty, too long or two lines, naming the field", async () => {
    for (const name of ["  ", "a".repeat(61), "Front\ndesk"]) {
      const response = await nothingSaved(() =>
        request("POST", "/api/devices", { siteId: northId, name }),
      );
      expect(response.status).toBe(400);
      expect((await errorOf(response)).details?.[0]?.path).toBe("name");
    }
  });
});

describe("GET /api/devices", () => {
  test("lists every device by site, then name, with whether it's online", async () => {
    await db.device.deleteMany();
    const minutes = 3;
    const online = await add("B online", northId);
    await markPaired(online.device.id, "token-online", new Date());
    const offline = await add("A offline", northId);
    await markPaired(
      offline.device.id,
      "token-offline",
      new Date(Date.now() - (minutes * 60_000 + 5_000)),
    );
    const waiting = await add("Waiting", southId);
    const expired = await add("Expired", southId);
    await db.device.update({
      where: { id: expired.device.id },
      data: { pairingExpiresAt: new Date(Date.now() - 1000) },
    });

    const response = await request("GET", "/api/devices");
    expect(response.status).toBe(200);
    const list = DeviceList.parse(await response.json());
    expect(list.onlineMinutes).toBe(minutes);
    expect(
      list.devices.map(({ name, pairing, isOnline }) => ({
        name,
        pairing,
        isOnline,
      })),
    ).toEqual([
      { name: "A offline", pairing: "PAIRED", isOnline: false },
      { name: "B online", pairing: "PAIRED", isOnline: true },
      { name: "Expired", pairing: "UNPAIRED", isOnline: false },
      { name: "Waiting", pairing: "CODE_WAITING", isOnline: false },
    ]);
    expect(list.devices[1]).toMatchObject({
      pairingExpiresAt: null,
      pairedAt: "2026-12-01T00:00:00.000Z",
      batteryLevel: 0.5,
      isCharging: true,
      appVersion: "1.0 (1)",
    });
    expect(list.devices[2]?.pairingExpiresAt).toBeNull();
    expect(list.devices[3]?.pairingExpiresAt).toBe(waiting.pairingExpiresAt);

    // The threshold is the admins' setting (D77).
    await writeSetting(db, "DEVICE_ONLINE_MINUTES", "10", "admin@example.org");
    const longer = DeviceList.parse(
      await (await request("GET", "/api/devices")).json(),
    );
    expect(longer.onlineMinutes).toBe(10);
    expect(longer.devices[0]).toMatchObject({
      name: "A offline",
      isOnline: true,
    });
    await writeSetting(db, "DEVICE_ONLINE_MINUTES", "3", "admin@example.org");
  });

  test("says when an outage's email went, and after how many minutes one goes", async () => {
    await db.device.deleteMany();
    const quiet = await add("Quiet", northId);
    await markPaired(
      quiet.device.id,
      "token-quiet",
      new Date("2026-12-14T00:00:00Z"),
    );
    await db.device.update({
      where: { id: quiet.device.id },
      data: { offlineAlertSentAt: new Date("2026-12-14T00:15:00Z") },
    });
    const fresh = await add("Fresh", northId);
    await markPaired(fresh.device.id, "token-fresh", new Date());

    const list = DeviceList.parse(
      await (await request("GET", "/api/devices")).json(),
    );
    expect(list.offlineAlertMinutes).toBe(15);
    expect(
      list.devices.map(({ name, offlineAlertSentAt }) => ({
        name,
        offlineAlertSentAt,
      })),
    ).toEqual([
      { name: "Fresh", offlineAlertSentAt: null },
      { name: "Quiet", offlineAlertSentAt: "2026-12-14T00:15:00.000Z" },
    ]);

    // The minutes are the admins' setting (D95).
    await writeSetting(
      db,
      "DEVICE_OFFLINE_ALERT_MINUTES",
      "30",
      "admin@example.org",
    );
    const longer = DeviceList.parse(
      await (await request("GET", "/api/devices")).json(),
    );
    expect(longer.offlineAlertMinutes).toBe(30);
    await writeSetting(
      db,
      "DEVICE_OFFLINE_ALERT_MINUTES",
      "15",
      "admin@example.org",
    );
  });

  test("never shows an unpaired device online, however recently it checked in", async () => {
    const added = await add("Recently unpaired");
    await markPaired(added.device.id, "token-recent", new Date());
    await request("POST", `/api/devices/${String(added.device.id)}/unpair`);
    const list = DeviceList.parse(
      await (await request("GET", "/api/devices")).json(),
    );
    expect(
      list.devices.find((device) => device.id === added.device.id),
    ).toMatchObject({ pairing: "UNPAIRED", isOnline: false });
  });
});

describe("PATCH /api/devices/:id", () => {
  test("renames a device, with its audit event", async () => {
    const { device } = await add("Old name");
    const response = await request(
      "PATCH",
      `/api/devices/${String(device.id)}`,
      { name: " New name " },
    );
    expect(response.status).toBe(200);
    expect(Device.parse(await response.json())).toMatchObject({
      id: device.id,
      name: "New name",
      pairing: "CODE_WAITING",
    });
    expect(await lastAudit()).toMatchObject({
      action: "device.renamed",
      entityId: String(device.id),
      summary: 'Device "Old name" renamed "New name"',
      details: { siteId: northId, from: "Old name" },
    });
  });

  test("records nothing when the name is the same", async () => {
    const { device } = await add("Same name");
    const response = await nothingSaved(() =>
      request("PATCH", `/api/devices/${String(device.id)}`, {
        name: "Same name",
      }),
    );
    expect(response.status).toBe(200);
  });

  test("refuses a device that doesn't exist, and fields it doesn't take", async () => {
    const missing = await request("PATCH", "/api/devices/999999", {
      name: "Anything",
    });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).message).toBe(
      "There's no device with that id.",
    );
    const { device } = await add("Stays put");
    const moved = await nothingSaved(() =>
      request("PATCH", `/api/devices/${String(device.id)}`, {
        name: "Stays put",
        siteId: southId,
      }),
    );
    expect(moved.status).toBe(400);
  });
});

describe("POST /api/devices/:id/pair-again", () => {
  test("revokes a paired device's token at once and gives it a new code", async () => {
    const { device } = await add("Paired once");
    await markPaired(device.id, "token-paired-once", new Date());

    const response = await request(
      "POST",
      `/api/devices/${String(device.id)}/pair-again`,
    );
    expect(response.status).toBe(200);
    const again = DevicePairingCode.parse(await response.json());
    expect(again.device).toMatchObject({
      pairing: "CODE_WAITING",
      isOnline: false,
      pairedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(again.device.revokedAt).not.toBeNull();

    const stored = await row(device.id);
    expect(stored.tokenHash).toBeNull();
    expect(stored.pairingCodeHash).toBe(hashSecret(again.pairingCode));
    expect(await lastAudit()).toMatchObject({
      action: "device.code_issued",
      summary: 'Device "Paired once" unpaired, with a new pairing code',
      details: { siteId: northId, wasPaired: true },
    });
    expect(JSON.stringify(await lastAudit())).not.toContain(again.pairingCode);
    expect(logLines.join("\n")).not.toContain(again.pairingCode);
  });

  test("replaces a code still waiting, leaving revokedAt alone", async () => {
    const first = await add("Never paired");
    const response = await request(
      "POST",
      `/api/devices/${String(first.device.id)}/pair-again`,
    );
    const again = DevicePairingCode.parse(await response.json());
    expect(again.pairingCode).not.toBe(first.pairingCode);
    expect(again.device.revokedAt).toBeNull();
    expect((await row(first.device.id)).pairingCodeHash).toBe(
      hashSecret(again.pairingCode),
    );
    expect((await lastAudit()).details).toEqual({
      siteId: northId,
      wasPaired: false,
    });
  });

  test("is a 404 for a device that doesn't exist", async () => {
    const response = await nothingSaved(() =>
      request("POST", "/api/devices/999999/pair-again"),
    );
    expect(response.status).toBe(404);
  });
});

describe("POST /api/devices/:id/unpair", () => {
  test("revokes the token and keeps the device", async () => {
    const { device } = await add("To unpair");
    await markPaired(device.id, "token-to-unpair", new Date());
    const response = await request(
      "POST",
      `/api/devices/${String(device.id)}/unpair`,
    );
    expect(response.status).toBe(200);
    const unpaired = Device.parse(await response.json());
    expect(unpaired).toMatchObject({ pairing: "UNPAIRED", isOnline: false });
    expect(unpaired.revokedAt).not.toBeNull();
    expect(await row(device.id)).toMatchObject({
      tokenHash: null,
      pairingCodeHash: null,
    });
    expect(await lastAudit()).toMatchObject({
      action: "device.unpaired",
      summary: 'Device "To unpair" unpaired',
      details: { siteId: northId, wasPaired: true },
    });
  });

  test("cancels a code waiting, without counting it as a revoked token", async () => {
    const { device } = await add("Code cancelled");
    const response = await request(
      "POST",
      `/api/devices/${String(device.id)}/unpair`,
    );
    const unpaired = Device.parse(await response.json());
    expect(unpaired).toMatchObject({ pairing: "UNPAIRED", revokedAt: null });
    expect(await row(device.id)).toMatchObject({
      pairingCodeHash: null,
      pairingExpiresAt: null,
    });
    expect(await lastAudit()).toMatchObject({
      summary: 'Device "Code cancelled": its pairing code was cancelled',
      details: { siteId: northId, wasPaired: false },
    });
  });

  test("changes and records nothing for a device already unpaired", async () => {
    const { device } = await add("Already unpaired");
    await request("POST", `/api/devices/${String(device.id)}/unpair`);
    const response = await nothingSaved(() =>
      request("POST", `/api/devices/${String(device.id)}/unpair`),
    );
    expect(response.status).toBe(200);
  });
});

describe("DELETE /api/devices/:id", () => {
  test("deletes a device no visit came from, paired or not", async () => {
    const { device } = await add("To delete");
    await markPaired(device.id, "token-to-delete", new Date());
    const response = await request(
      "DELETE",
      `/api/devices/${String(device.id)}`,
    );
    expect(response.status).toBe(204);
    expect(await db.device.findUnique({ where: { id: device.id } })).toBeNull();
    expect(await lastAudit()).toMatchObject({
      action: "device.deleted",
      entityId: String(device.id),
      summary: 'Device "To delete" deleted from site "Example North"',
      details: { siteId: northId, wasPaired: true },
    });
  });

  test("refuses a device a visit came from, saving nothing (D70)", async () => {
    const { device } = await add("Has a visit");
    await db.visit.create({
      data: {
        siteId: northId,
        buttonName: "Visitor",
        buttonLabel: "Visitor",
        buttonType: "CHECK_IN",
        visitorName: "Sam Example",
        status: "SIGNED_OUT",
        signedInAt: new Date("2026-12-01T00:00:00Z"),
        signInDeviceId: device.id,
        signInKey: "key-1",
        deleteAfter: new Date("2027-12-01T00:00:00Z"),
      },
    });
    const response = await nothingSaved(() =>
      request("DELETE", `/api/devices/${String(device.id)}`),
    );
    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual([
      { path: "", rule: "device_has_visits" },
    ]);
  });

  test("is a 404 for a device that doesn't exist, or an id that isn't one", async () => {
    for (const id of ["999999", "0", "abc"]) {
      const response = await request("DELETE", `/api/devices/${id}`);
      expect(response.status).toBe(404);
    }
  });
});

describe("who can use the device routes", () => {
  test("someone who isn't an admin gets 403 on every one, and nothing changes", async () => {
    const { device } = await add("Admins only");
    const id = String(device.id);
    const calls: [string, string, unknown?][] = [
      ["GET", "/api/devices"],
      ["POST", "/api/devices", { siteId: northId, name: "Sneaky" }],
      ["PATCH", `/api/devices/${id}`, { name: "Sneaky" }],
      ["POST", `/api/devices/${id}/pair-again`],
      ["POST", `/api/devices/${id}/unpair`],
      ["DELETE", `/api/devices/${id}`],
    ];
    for (const [method, path, body] of calls) {
      const response = await nothingSaved(() =>
        request(method, path, body, { email: "staff@example.org" }),
      );
      expect(response.status).toBe(403);
    }
  });
});
