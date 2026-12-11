import { afterAll, beforeAll, expect, test } from "vitest";
import { signOutDueVisits } from "./auto-sign-out.js";
import type { Database } from "./db.js";
import { createLogger } from "./logger.js";
import { createScheduler } from "./scheduler.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// Signing out visits whose window or day has ended (brief 4, F2; D90), and
// the minute scheduler that runs it. Every place and visit is invented.

let testDb: TestDatabase;
let db: Database;
let siteId = 0;
let deviceId = 0;
let nextKey = 0;

// Brisbane times on 11 December, as UTC.
const at = (time: string, day = 11) =>
  new Date(
    Temporal.ZonedDateTime.from(
      `2026-12-${String(day)}T${time}[Australia/Brisbane]`,
    ).epochMilliseconds,
  );

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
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
        endOfDaySignOut: "17:30",
      },
    })
  ).id;
  deviceId = (await db.device.create({ data: { siteId, name: "Front desk" } }))
    .id;
});
afterAll(async () => {
  await testDb.close();
});

async function visit({
  signedInAt = at("09:00"),
  expectedOutAt,
  status = "SIGNED_IN",
}: {
  signedInAt?: Date;
  expectedOutAt: Date | null;
  status?: "SIGNED_IN" | "SIGNED_OUT" | "DELIVERED";
}): Promise<number> {
  nextKey += 1;
  return (
    await db.visit.create({
      data: {
        siteId,
        buttonName: "Visitors",
        buttonLabel: "Visiting",
        buttonType: status === "DELIVERED" ? "DELIVERY" : "CHECK_IN",
        visitorName: "Alex Sample",
        status,
        signedInAt,
        expectedOutAt,
        signedOutAt: status === "SIGNED_OUT" ? at("10:00") : null,
        signOutMethod: status === "SIGNED_OUT" ? "KIOSK" : null,
        signInDeviceId: deviceId,
        signInKey: `key-${String(nextKey)}`,
        deleteAfter: new Date("2099-01-01T00:00:00Z"),
      },
    })
  ).id;
}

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

test("signs out at the window's end, and at the end of day, each as it's due", async () => {
  const window = await visit({ expectedOutAt: at("11:00") });
  const toEndOfDay = await visit({ expectedOutAt: at("17:30") });
  const noWindow = await visit({ expectedOutAt: null });
  // The end of day moved earlier after they signed in.
  const pastEndOfDay = await visit({ expectedOutAt: at("18:00") });
  const left = await visit({
    expectedOutAt: at("11:00"),
    status: "SIGNED_OUT",
  });
  const delivery = await visit({ expectedOutAt: null, status: "DELIVERED" });

  // A second before the window ends: nothing.
  expect(await signOutDueVisits(db, at("10:59:59"))).toEqual({
    windowEnded: 0,
    endOfDay: 0,
  });
  expect(await signOutDueVisits(db, at("11:00:30"))).toEqual({
    windowEnded: 1,
    endOfDay: 0,
  });
  expect(await stateOf(window)).toEqual({
    status: "SIGNED_OUT",
    signedOutAt: at("11:00"),
    signOutMethod: "VISIT_WINDOW",
    signedOutBy: null,
  });
  expect((await stateOf(toEndOfDay)).status).toBe("SIGNED_IN");

  expect(await signOutDueVisits(db, at("17:30:20"))).toEqual({
    windowEnded: 0,
    endOfDay: 3,
  });
  for (const id of [toEndOfDay, noWindow, pastEndOfDay]) {
    expect(await stateOf(id)).toEqual({
      status: "SIGNED_OUT",
      signedOutAt: at("17:30"),
      signOutMethod: "END_OF_DAY",
      signedOutBy: null,
    });
  }
  // Those already out, and deliveries, are left alone.
  expect((await stateOf(left)).signOutMethod).toBe("KIOSK");
  expect((await stateOf(delivery)).status).toBe("DELIVERED");

  // Each has an audit event, by the system.
  const audits = await db.auditEvent.findMany({
    where: {
      action: "visit.signed_out",
      entityId: { in: [window, toEndOfDay].map(String) },
    },
    orderBy: { id: "asc" },
  });
  expect(audits.map((a) => [a.actor, a.summary, a.details])).toEqual([
    [
      "system",
      `Visit ${String(window)} signed out at the end of its window`,
      { siteId, method: "VISIT_WINDOW" },
    ],
    [
      "system",
      `Visit ${String(toEndOfDay)} signed out at the site's end of day`,
      { siteId, method: "END_OF_DAY" },
    ],
  ]);

  // Running again changes nothing.
  expect(await signOutDueVisits(db, at("17:31"))).toEqual({
    windowEnded: 0,
    endOfDay: 0,
  });
});

test("a visit missed while the API was down is signed out when it was due", async () => {
  const yesterday = await visit({
    signedInAt: at("09:00", 10),
    expectedOutAt: at("17:30", 10),
  });
  await signOutDueVisits(db, at("08:00"));
  expect(await stateOf(yesterday)).toMatchObject({
    status: "SIGNED_OUT",
    signedOutAt: at("17:30", 10),
    signOutMethod: "END_OF_DAY",
  });
});

test("the scheduler runs each task in turn, and one failing doesn't stop the rest", async () => {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level: "info",
    write: (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  });
  const ran: string[] = [];
  const scheduler = createScheduler({
    logger,
    now: () => at("12:00"),
    tasks: [
      {
        name: "first",
        run: (now) => {
          ran.push(`first ${now.toISOString()}`);
          return Promise.reject(new Error("broken"));
        },
      },
      {
        name: "second",
        run: () => {
          ran.push("second");
          return Promise.resolve();
        },
      },
    ],
  });
  await scheduler.runOnce();
  expect(ran).toEqual([`first ${at("12:00").toISOString()}`, "second"]);
  expect(lines).toContainEqual(
    expect.objectContaining({
      level: "error",
      msg: "A scheduled task failed",
      task: "first",
    }),
  );
  await scheduler.stop();
  await scheduler.runOnce();
  expect(ran).toHaveLength(2);
});
