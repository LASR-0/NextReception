import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Database } from "./db.js";
import { deviceOfflineTask, queueOfflineAlerts } from "./device-offline.js";
import { checkIn } from "./devices.js";
import { NOT_SHOWN } from "./kiosk-config.js";
import { createLogger } from "./logger.js";
import { createComposer } from "./notification-emails.js";
import { seedSettings, writeSetting } from "./settings.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// The offline-device email (brief 4, H1; D95). Every place and device is
// invented.

const ADMINS = new Set(["admin@example.org", "second@example.org"]);
const BRANDING = {
  organisationName: "Example Org",
  publicOrigin: "https://reception.example.org",
};
// 10:00 am in Brisbane.
const NOW = new Date("2026-12-11T00:00:00Z");
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000);

let testDb: TestDatabase;
let db: Database;
let siteId = 0;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(
    db,
    { EMAIL_DOMAIN: "example.org" },
    createLogger({ level: "error", write: () => undefined }),
  );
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
});
afterAll(async () => {
  await testDb.close();
});

const device = async (
  name: string,
  { paired = true, lastSeenAt }: { paired?: boolean; lastSeenAt: Date | null },
) =>
  (
    await db.device.create({
      data: {
        siteId,
        name,
        tokenHash: paired ? randomBytes(32).toString("hex") : null,
        pairedAt: paired ? minutesAgo(600) : null,
        lastSeenAt,
        batteryLevel: 0.12,
        isCharging: false,
      },
    })
  ).id;

const offlineEmails = () =>
  db.notification.findMany({
    where: { kind: "DEVICE_OFFLINE" },
    orderBy: { id: "asc" },
  });

test("a paired iPad quiet for 15 minutes is emailed about once, to the admins", async () => {
  const quiet = await device("Front desk", { lastSeenAt: minutesAgo(16) });
  await device("Back door", { lastSeenAt: minutesAgo(5) });
  await device("Unpaired", { paired: false, lastSeenAt: minutesAgo(600) });
  await device("Never started", { lastSeenAt: null });

  expect(await queueOfflineAlerts(db, ADMINS, NOW)).toEqual([quiet]);
  expect(
    (await offlineEmails()).map((n) => [n.deviceId, n.siteId, n.toEmail]),
  ).toEqual([
    [quiet, siteId, "admin@example.org"],
    [quiet, siteId, "second@example.org"],
  ]);
  // Once per outage.
  expect(await queueOfflineAlerts(db, ADMINS, minutesAgo(-1))).toEqual([]);

  const [first] = await offlineEmails();
  if (first === undefined) throw new Error("queued");
  const email = await createComposer(db, BRANDING)(first);
  expect(email?.subject).toBe(
    "The kiosk iPad at Example North has stopped checking in",
  );
  expect(email?.text).toContain(
    "Front desk last checked in at 9:44 am AEST. Its battery was at 12%, not charging.",
  );
});

test("its next check-in ends the outage: the email isn't sent, and the next outage is emailed", async () => {
  const [first] = await offlineEmails();
  const deviceId = first?.deviceId ?? 0;
  await checkIn(
    db,
    { id: deviceId, siteId },
    { appVersion: "1.0", batteryLevel: 0.5, isCharging: true },
    { organisation: NOT_SHOWN, version: 1 },
    minutesAgo(-1),
  );
  if (first === undefined) throw new Error("queued");
  expect(await createComposer(db, BRANDING)(first)).toBeNull();

  // Quiet again for 15 minutes after that check-in: a new outage. (Other
  // iPads here have gone quiet by then too.)
  expect(await queueOfflineAlerts(db, ADMINS, minutesAgo(-10))).not.toContain(
    deviceId,
  );
  expect(await queueOfflineAlerts(db, ADMINS, minutesAgo(-17))).toContain(
    deviceId,
  );
});

test("goes to ALERT_EMAILS when they're set, after DEVICE_OFFLINE_ALERT_MINUTES", async () => {
  await writeSetting(db, "ALERT_EMAILS", "it@example.org", "system");
  await writeSetting(db, "DEVICE_OFFLINE_ALERT_MINUTES", "60", "system");
  const later = await device("Side gate", { lastSeenAt: minutesAgo(30) });
  expect(await queueOfflineAlerts(db, ADMINS, NOW)).toEqual([]);
  expect(await queueOfflineAlerts(db, ADMINS, minutesAgo(-31))).toEqual([
    later,
  ]);
  expect(
    (await offlineEmails())
      .filter((n) => n.deviceId === later)
      .map((n) => n.toEmail),
  ).toEqual(["it@example.org"]);
});

test("the task logs an alert line for each, and wakes the outbox", async () => {
  const quiet = await device("Loading dock", { lastSeenAt: minutesAgo(600) });
  const lines: Record<string, unknown>[] = [];
  let woken = 0;
  const task = deviceOfflineTask(
    db,
    ADMINS,
    createLogger({
      level: "info",
      write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    }),
    () => {
      woken += 1;
    },
  );
  await task.run(NOW);
  expect(lines).toContainEqual(
    expect.objectContaining({
      level: "warn",
      alert: "device_offline",
      deviceId: quiet,
    }),
  );
  expect(woken).toBe(1);
});
