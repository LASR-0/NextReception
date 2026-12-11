import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Database } from "./db.js";
import { createLogger } from "./logger.js";
import { createComposer, reminderContent } from "./notification-emails.js";
import { queueReminders } from "./reminders.js";
import { seedSettings } from "./settings.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// The daily reminder (brief 4, F3; D100). Every person, place and visit is
// invented.

const BRANDING = {
  organisationName: "Example Org",
  publicOrigin: "https://reception.example.org",
};

let testDb: TestDatabase;
let db: Database;
let siteId = 0;
let quietSiteId = 0;
let deviceId = 0;
let nextKey = 0;
const people: Record<string, number> = {};
const person = (first: string) => people[first] ?? 0;

// Brisbane times, as UTC.
const at = (time: string, day = 11) =>
  new Date(
    Temporal.ZonedDateTime.from(
      `2026-12-${String(day)}T${time}[Australia/Brisbane]`,
    ).epochMilliseconds,
  );

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(
    db,
    { EMAIL_DOMAIN: "example.org" },
    createLogger({ level: "error", write: () => undefined }),
  );
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = (hrtId: number, name: string) =>
    db.location.create({
      data: {
        hrtId,
        name,
        state: "QLD",
        timezone: "Australia/Brisbane",
        isActive: true,
        syncedAt,
      },
    });
  const north = await location(1, "Example North");
  const south = await location(2, "Example South");
  siteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: north.id,
        displayName: "Example North",
        timezone: "Australia/Brisbane",
        endOfDaySignOut: "17:30",
        signOutReminderAt: "15:00",
      },
    })
  ).id;
  // No reminder time.
  quietSiteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: south.id,
        displayName: "Example South",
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
          locationId: north.id,
          isActive: true,
          derivedEmail: `${first.toLowerCase()}@example.org`,
          syncedAt,
        },
      })
    ).id;
  }
});
afterAll(async () => {
  await testDb.close();
});

async function visit({
  site = siteId,
  name = "Alex Sample",
  signedInAt = at("09:00"),
  status = "SIGNED_IN",
  told = ["Sam"],
  claimedBy = null,
}: {
  site?: number;
  name?: string;
  signedInAt?: Date;
  status?: "SIGNED_IN" | "SIGNED_OUT" | "DELIVERED";
  told?: string[];
  claimedBy?: string | null;
}): Promise<number> {
  nextKey += 1;
  const { id } = await db.visit.create({
    data: {
      siteId: site,
      buttonName: "Visitors",
      buttonLabel: "Visiting",
      buttonType: status === "DELIVERED" ? "DELIVERY" : "CHECK_IN",
      visitorName: name,
      status,
      signedInAt,
      expectedOutAt: at("17:30"),
      signInDeviceId: deviceId,
      signInKey: `key-${String(nextKey)}`,
      deleteAfter: new Date("2099-01-01T00:00:00Z"),
      claimedByPersonId: claimedBy === null ? null : person(claimedBy),
      claimedAt: claimedBy === null ? null : signedInAt,
    },
  });
  for (const first of told) {
    await db.notification.create({
      data: {
        kind: "ARRIVAL",
        visitId: id,
        personId: person(first),
        toEmail: `${first.toLowerCase()}@example.org`,
        status: "SENT",
      },
    });
  }
  return id;
}

const reminders = () =>
  db.notification.findMany({
    where: { kind: "SIGN_OUT_REMINDER" },
    orderBy: { id: "asc" },
  });

describe("the daily reminder", () => {
  let toldBoth = 0;
  let claimed = 0;

  test("is queued at the site's time, once, for each person responsible", async () => {
    toldBoth = await visit({ told: ["Sam", "Bea"] });
    claimed = await visit({ name: "Jo Sample", claimedBy: "Dan" });
    await visit({ status: "SIGNED_OUT" });
    await visit({ status: "DELIVERED" });
    // After the reminder time: not on today's reminder.
    await visit({ signedInAt: at("15:10"), told: ["Bea"] });
    // At a site with no reminder time.
    await visit({ site: quietSiteId, told: ["Bea"] });

    expect(await queueReminders(db, at("14:59:59"))).toBe(0);
    expect(await queueReminders(db, at("15:00:20"))).toBe(3);
    const queued = await reminders();
    expect(queued.map((n) => [n.personId, n.toEmail, n.siteId])).toEqual([
      [person("Sam"), "sam@example.org", siteId],
      [person("Bea"), "bea@example.org", siteId],
      [person("Dan"), "dan@example.org", siteId],
    ]);
    // Dated at the reminder time, which marks today's as done.
    expect(
      queued.every((n) => n.createdAt.getTime() === at("15:00").getTime()),
    ).toBe(true);
    expect(await queueReminders(db, at("15:01"))).toBe(0);
    expect(await queueReminders(db, at("15:30"))).toBe(0);
  });

  test("lists each person's own visitors, with Sign out and Set when they'll leave", async () => {
    const [forSam, , forDan] = await reminders();
    if (forSam === undefined || forDan === undefined) throw new Error("queued");
    const compose = createComposer(db, BRANDING, () => at("15:00:30"));

    const sam = await compose(forSam);
    expect(sam?.subject).toBe(
      "Alex Sample is still signed in at Example North",
    );
    expect(sam?.text).toContain(
      "Signed in at 9:00 am AEST. Expected to leave at 5:30 pm AEST.",
    );
    expect(sam?.text).not.toContain("Jo Sample");
    expect(
      (
        await db.hostLink.findMany({
          where: { notificationId: forSam.id },
          orderBy: { id: "asc" },
        })
      ).map((l) => [l.action, l.visitId, l.personId]),
    ).toEqual([
      ["SIGN_OUT", toldBoth, person("Sam")],
      ["SET_WINDOW", toldBoth, person("Sam")],
    ]);

    // Claimed: the claimer's, not those first told.
    const dan = await compose(forDan);
    expect(dan?.subject).toBe("Jo Sample is still signed in at Example North");
    expect(
      (
        await db.hostLink.findFirstOrThrow({
          where: { notificationId: forDan.id },
        })
      ).visitId,
    ).toBe(claimed);
  });

  test("isn't sent when the visitors have all left by then", async () => {
    const [, forBea] = await reminders();
    if (forBea === undefined) throw new Error("queued");
    await db.visit.update({
      where: { id: toldBoth },
      data: { status: "SIGNED_OUT", signedOutAt: at("15:00:10") },
    });
    expect(
      await createComposer(db, BRANDING, () => at("15:00:30"))(forBea),
    ).toBeNull();
  });

  test("comes again the next day, and not after its hour has passed", async () => {
    // The day's end signed yesterday's visitors out.
    await db.visit.updateMany({
      where: { status: "SIGNED_IN" },
      data: { status: "SIGNED_OUT", signedOutAt: at("17:30") },
    });
    await visit({ signedInAt: at("09:00", 12), told: ["Bea"] });
    expect(await queueReminders(db, at("16:00", 12))).toBe(0);
    expect(await queueReminders(db, at("15:05", 12))).toBe(1);
  });
});

test("several visitors are counted in the subject", () => {
  const urls = new Map([
    ["SIGN_OUT" as const, "https://reception.example.org/links/a"],
    ["SET_WINDOW" as const, "https://reception.example.org/links/b"],
  ]);
  const visitor = { signedInAt: "9:00 am AEST", leavesAt: null, urls };
  const content = reminderContent("sam@example.org", "Example North", [
    { ...visitor, visitorName: "Alex Sample" },
    { ...visitor, visitorName: "" },
  ]);
  expect(content.subject).toBe(
    "2 of your visitors are still signed in at Example North",
  );
  expect(
    content.blocks.map((b) => (b.kind === "item" ? b.title : null)),
  ).toEqual([null, { typed: "Alex Sample" }, "A visitor"]);
});
