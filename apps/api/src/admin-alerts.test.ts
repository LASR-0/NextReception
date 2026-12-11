import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import {
  ALERT_WINDOW_MS,
  createAdminAlerts,
  queueAdminAlert,
} from "./admin-alerts.js";
import type { Database } from "./db.js";
import { createLogger } from "./logger.js";
import { createComposer } from "./notification-emails.js";
import { seedSettings, writeSetting } from "./settings.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// Admin alerts by email (brief 4, H2; D92). Every place, address and
// visitor is invented.

const ADMINS = new Set(["second@example.org", "admin@example.org"]);
const BRANDING = {
  organisationName: "Example Org",
  publicOrigin: "https://reception.example.org",
};
// 10:00 am in Brisbane.
const NOW = new Date("2026-12-11T00:00:00Z");
const HOUR = 60 * 60 * 1000;
const later = (ms: number) => new Date(NOW.getTime() + ms);

let testDb: TestDatabase;
let db: Database;
let siteId = 0;
let deviceId = 0;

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
  deviceId = (await db.device.create({ data: { siteId, name: "Front desk" } }))
    .id;
});
afterAll(async () => {
  await testDb.close();
});
beforeEach(async () => {
  await db.notification.deleteMany();
  await writeSetting(db, "ALERT_EMAILS", "", "system");
});

const alerts = () =>
  db.notification.findMany({
    where: { kind: "ADMIN_ALERT" },
    orderBy: { id: "asc" },
  });

const backupFailed = { kind: "BACKUP_FAILED" } as const;
const syncFailed = {
  kind: "HRT_SYNC_FAILED",
  reason: "unreachable",
  message: "HRT couldn't be reached.",
} as const;
const emailsFailing = {
  kind: "EMAILS_FAILING",
  failedKind: "ARRIVAL",
} as const;

let nextKey = 0;
async function visitReachingNobody(
  buttonType: "CHECK_IN" | "DELIVERY" = "CHECK_IN",
): Promise<number> {
  nextKey += 1;
  return (
    await db.visit.create({
      data: {
        siteId,
        buttonName: "Front door visitors",
        buttonLabel: "Visitor",
        buttonType,
        visitorName: "Alex Visitor",
        visitorCompany: "Visitor Co",
        status: buttonType === "DELIVERY" ? "DELIVERED" : "SIGNED_IN",
        signedInAt: new Date("2026-12-10T23:05:00Z"),
        signInDeviceId: deviceId,
        signInKey: `key-${String(nextKey)}`,
        deleteAfter: new Date("2027-12-11T00:00:00Z"),
      },
    })
  ).id;
}

test("queues one row per alert recipient, the admins by default", async () => {
  expect(await queueAdminAlert(db, ADMINS, syncFailed, NOW)).toBe("queued");
  const rows = await alerts();
  expect(rows.map((r) => r.toEmail)).toEqual([
    "admin@example.org",
    "second@example.org",
  ]);
  for (const row of rows) {
    expect(row).toMatchObject({
      alertKind: "HRT_SYNC_FAILED",
      status: "QUEUED",
      personId: null,
      visitId: null,
      createdAt: NOW,
      nextAttemptAt: NOW,
    });
    expect(JSON.parse(row.details ?? "null")).toEqual({
      reason: "unreachable",
      message: "HRT couldn't be reached.",
    });
  }
});

test("goes to ALERT_EMAILS when they're set", async () => {
  await writeSetting(db, "ALERT_EMAILS", "it@example.org", "system");
  await queueAdminAlert(db, ADMINS, backupFailed, NOW);
  expect((await alerts()).map((r) => r.toEmail)).toEqual(["it@example.org"]);
});

test("emails each kind at most once in 24 hours", async () => {
  expect(await queueAdminAlert(db, ADMINS, backupFailed, NOW)).toBe("queued");
  expect(
    await queueAdminAlert(db, ADMINS, backupFailed, later(ALERT_WINDOW_MS - 1)),
  ).toBe("already_sent");
  expect(
    await queueAdminAlert(db, ADMINS, backupFailed, later(ALERT_WINDOW_MS)),
  ).toBe("queued");
  expect(await alerts()).toHaveLength(4);
});

test("emails no more than 3 alerts in 24 hours, counting alerts, not emails", async () => {
  const visitId = await visitReachingNobody();
  expect(await queueAdminAlert(db, ADMINS, syncFailed, NOW)).toBe("queued");
  expect(await queueAdminAlert(db, ADMINS, backupFailed, later(HOUR))).toBe(
    "queued",
  );
  expect(
    await queueAdminAlert(db, ADMINS, emailsFailing, later(2 * HOUR)),
  ).toBe("queued");
  // Six emails so far, but three alerts: the fourth kind is a log line.
  expect(
    await queueAdminAlert(
      db,
      ADMINS,
      { kind: "VISIT_REACHED_NOBODY", visitId },
      later(3 * HOUR),
    ),
  ).toBe("limit_reached");
  // Once the first has left the window, there's room again.
  expect(
    await queueAdminAlert(
      db,
      ADMINS,
      { kind: "VISIT_REACHED_NOBODY", visitId },
      later(ALERT_WINDOW_MS),
    ),
  ).toBe("queued");
  expect((await alerts()).map((r) => r.alertKind)).toEqual([
    "HRT_SYNC_FAILED",
    "HRT_SYNC_FAILED",
    "BACKUP_FAILED",
    "BACKUP_FAILED",
    "EMAILS_FAILING",
    "EMAILS_FAILING",
    "VISIT_REACHED_NOBODY",
    "VISIT_REACHED_NOBODY",
  ]);
});

test("counts an alert that failed or was never sent, as it was raised", async () => {
  await queueAdminAlert(db, ADMINS, backupFailed, NOW);
  await db.notification.updateMany({ data: { status: "FAILED" } });
  expect(await queueAdminAlert(db, ADMINS, backupFailed, later(HOUR))).toBe(
    "already_sent",
  );
});

test("isn't limited by offline-device emails, which are outside D92", async () => {
  await db.notification.create({
    data: {
      kind: "DEVICE_OFFLINE",
      deviceId,
      siteId,
      toEmail: "admin@example.org",
      createdAt: NOW,
    },
  });
  await queueAdminAlert(db, ADMINS, syncFailed, NOW);
  await queueAdminAlert(db, ADMINS, backupFailed, NOW);
  expect(await queueAdminAlert(db, ADMINS, emailsFailing, NOW)).toBe("queued");
});

test("keeps a reached-nobody alert with its visit, and nothing the visitor typed", async () => {
  const visitId = await visitReachingNobody();
  await queueAdminAlert(
    db,
    ADMINS,
    { kind: "VISIT_REACHED_NOBODY", visitId },
    NOW,
  );
  const [row] = await alerts();
  expect(row).toMatchObject({ visitId, details: null });
});

test("raise logs what happened, wakes the outbox only when it queued, and never throws", async () => {
  const lines: Record<string, unknown>[] = [];
  let woken = 0;
  const raiser = createAdminAlerts({
    db,
    adminEmails: ADMINS,
    logger: createLogger({
      level: "debug",
      write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    }),
    onQueued: () => {
      woken += 1;
    },
    now: () => NOW,
  });
  expect(await raiser.raise(backupFailed)).toBe("queued");
  expect(await raiser.raise(backupFailed)).toBe("already_sent");
  expect(woken).toBe(1);
  expect(lines.map((l) => [l.msg, l.alertKind, l.why])).toEqual([
    ["Admin alert queued", "BACKUP_FAILED", undefined],
    ["Admin alert not emailed", "BACKUP_FAILED", "already_sent"],
  ]);
  // A visit that doesn't exist breaks the foreign key: logged, not thrown.
  expect(
    await raiser.raise({ kind: "VISIT_REACHED_NOBODY", visitId: 999_999 }),
  ).toBeNull();
  expect(lines.at(-1)).toMatchObject({
    level: "error",
    msg: "Couldn't queue an admin alert",
    alertKind: "VISIT_REACHED_NOBODY",
  });
});

// The emails.

async function emailFor(alert: Parameters<typeof queueAdminAlert>[2]) {
  await writeSetting(db, "ALERT_EMAILS", "admin@example.org", "system");
  await queueAdminAlert(db, ADMINS, alert, NOW);
  const [row] = await alerts();
  if (row === undefined) throw new Error("No alert queued");
  const message = await createComposer(db, BRANDING, () => NOW)(row);
  if (message === null) throw new Error("No email built");
  return message;
}

test("the HRT sync email says why it failed", async () => {
  const email = await emailFor(syncFailed);
  expect(email.to).toBe("admin@example.org");
  expect(email.subject).toBe("The HRT sync failed");
  expect(email.text).toContain("HRT couldn't be reached.");
  expect(email.text).toContain("The sync tries again after 6 hours");
  expect(email.text).toContain("https://reception.example.org/");
  expect(email.text).toContain("at most once a day");
});

test("the backup email points at the log", async () => {
  const email = await emailFor(backupFailed);
  expect(email.subject).toBe("The daily backup failed");
  expect(email.text).toContain("look for backup_failed");
});

test("the emails-failing email counts the day's failed emails, not alerts", async () => {
  const failed = (kind: "ARRIVAL" | "ADMIN_ALERT", at: Date) =>
    db.notification.create({
      data: {
        kind,
        ...(kind === "ADMIN_ALERT" ? { alertKind: "BACKUP_FAILED" } : {}),
        toEmail: "someone@example.org",
        status: "FAILED",
        createdAt: at,
      },
    });
  await failed("ARRIVAL", later(-HOUR));
  await failed("ARRIVAL", later(-2 * HOUR));
  await failed("ARRIVAL", later(-ALERT_WINDOW_MS - HOUR));
  await failed("ADMIN_ALERT", later(-HOUR));
  await writeSetting(db, "ALERT_EMAILS", "admin@example.org", "system");
  await queueAdminAlert(db, ADMINS, emailsFailing, NOW);
  const row = await db.notification.findFirstOrThrow({
    where: { alertKind: "EMAILS_FAILING" },
  });
  const email = await createComposer(db, BRANDING, () => NOW)(row);
  expect(email?.subject).toBe("Emails have been failing to send");
  expect(email?.text).toContain(
    "In the day before this alert, 2 emails couldn't be sent, even after 5 tries.",
  );
  expect(email?.text).toContain("the mail relay is answering again");
});

test("the reached-nobody email names the site, button and time, never the visitor", async () => {
  const visitId = await visitReachingNobody();
  const email = await emailFor({ kind: "VISIT_REACHED_NOBODY", visitId });
  expect(email.subject).toBe("A visitor at Example North reached nobody");
  expect(email.text).toContain(
    "Someone signed in with Visitor at 9:05 am AEST, and nobody could be told.",
  );
  expect(email.text).toContain("routing warnings");
  for (const part of [email.text, email.html]) {
    expect(part).not.toContain("Alex");
    expect(part).not.toContain("Visitor Co");
  }
});

test("the reached-nobody email for a delivery says so", async () => {
  const visitId = await visitReachingNobody("DELIVERY");
  const email = await emailFor({ kind: "VISIT_REACHED_NOBODY", visitId });
  expect(email.subject).toBe("A delivery at Example North reached nobody");
  expect(email.text).toContain(
    "A delivery was signed in with Visitor at 9:05 am AEST",
  );
});
