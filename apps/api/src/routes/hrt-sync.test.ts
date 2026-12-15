import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ErrorResponse, HrtSyncStatus } from "@nextreception/contract";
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
import { createHrtClient } from "../hrt/client.js";
import { type SyncRunner, createSyncRunner } from "../hrt/runner.js";
import { createLogger } from "../logger.js";
import { seedSettings } from "../settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import {
  STAND_IN_KEY,
  type StandInHrt,
  startStandInHrt,
} from "../test-support/stand-in-hrt.js";
import { apiRoutes } from "./index.js";

// The sync routes through the whole app, as a browser reaches them through
// Caddy, against the stand-in HRT.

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
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: runner,
  });
  server = createApp(config, { logger, api }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await runner.stop();
  await testDb.close();
  await hrt.close();
});
beforeEach(async () => {
  await runner.idle();
  hrt.reset();
});

// A request as Caddy passes it on, from this person's dashboard; `headers`
// overrides any of them.
const as = (
  email: string,
  method = "GET",
  headers: Record<string, string> = {},
): RequestInit => ({
  method,
  headers: {
    "X-Proxy-Secret": config.proxySecret,
    "X-User-Email": email,
    "Sec-Fetch-Site": "same-origin",
    ...headers,
  },
});
const press = (
  email = "admin@example.org",
  headers: Record<string, string> = {},
) => fetch(`${base}/api/hrt-sync`, as(email, "POST", headers));
const codeOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error.code;

describe("POST /api/hrt-sync (Sync now)", () => {
  test("starts a sync for an admin, answering at once", async () => {
    hrt.answer("/api/users", { delayMs: 100, body: [] });
    const response = await press();
    expect(response.status).toBe(202);
    expect(HrtSyncStatus.parse(await response.json()).running).toBe(true);
    await runner.idle();
    const last = await db.auditEvent.findFirst({ orderBy: { id: "desc" } });
    expect(last).toMatchObject({
      action: "hrt.sync.succeeded",
      actor: "admin@example.org",
    });
  });

  test("pressed twice quickly, runs one sync and tells the second caller", async () => {
    hrt.answer("/api/users", { delayMs: 100, body: [] });
    const [first, second] = await Promise.all([press(), press()]);
    expect([first.status, second.status].sort()).toEqual([202, 409]);
    const refused = first.status === 409 ? first : second;
    expect(await refused.json()).toMatchObject({
      error: { code: "conflict", message: "A sync is already running." },
    });
    await runner.idle();
    expect(hrt.requests.filter((r) => r.path === "/api/users")).toHaveLength(1);
  });

  test("refuses a staff member who isn't an admin", async () => {
    const response = await press("staff@example.org");
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("forbidden");
    expect(hrt.requests).toHaveLength(0);
  });

  test("refuses a press from another site (CSRF)", async () => {
    const response = await press("admin@example.org", {
      "Sec-Fetch-Site": "cross-site",
    });
    expect(response.status).toBe(403);
    expect(hrt.requests).toHaveLength(0);
  });
});

describe("GET /api/hrt-sync", () => {
  test("gives any staff member the status, in the contract's shape", async () => {
    await press();
    await runner.idle();
    const response = await fetch(
      `${base}/api/hrt-sync`,
      as("staff@example.org"),
    );
    expect(response.status).toBe(200);
    const status = HrtSyncStatus.parse(await response.json());
    expect(status).toMatchObject({
      running: false,
      lastRun: { succeeded: true },
    });
  });
});
