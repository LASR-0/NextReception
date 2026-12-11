import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Database } from "./db.js";
import { hashLinkToken } from "./host-links.js";
import { createLogger } from "./logger.js";
import { createComposer, siteTime } from "./notification-emails.js";
import { seedSettings } from "./settings.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// Each notification's email, as the outbox builds it (brief 4). Every
// person, place and visit is invented.

let testDb: TestDatabase;
let db: Database;
let siteId = 0;
let deviceId = 0;
let personId = 0;
let nextKey = 0;

const BRANDING = {
  organisationName: "Example Org",
  publicOrigin: "https://reception.example.org",
};
// 9:05 am in Brisbane.
const signedInAt = new Date("2026-12-10T23:05:00Z");
// The email goes a minute later.
const NOW = new Date("2026-12-10T23:06:00Z");

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(
    db,
    { EMAIL_DOMAIN: "example.org" },
    createLogger({ level: "error", write: () => undefined }),
  );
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
  personId = (
    await db.person.create({
      data: {
        hrtId: 100,
        firstName: "Sam",
        lastName: "Example",
        legalFirstName: "Sam",
        legalLastName: "Example",
        title: "Staff",
        departmentId: department.id,
        locationId: location.id,
        isActive: true,
        derivedEmail: "sam.example@example.org",
        syncedAt,
      },
    })
  ).id;
});
afterAll(async () => {
  await testDb.close();
});

async function arrivalFor(visit: {
  buttonType: "CHECK_IN" | "NOTIFY" | "DELIVERY";
  visitorName: string;
  visitorCompany?: string;
  courierName?: string;
  answers?: { fieldType: "TEXT" | "COMPANY"; title: string; value: string }[];
}) {
  nextKey += 1;
  const { id } = await db.visit.create({
    data: {
      siteId,
      buttonName: "A button",
      buttonLabel: "A button",
      buttonType: visit.buttonType,
      visitorName: visit.visitorName,
      visitorCompany: visit.visitorCompany ?? null,
      courierName: visit.courierName ?? null,
      status: visit.buttonType === "DELIVERY" ? "DELIVERED" : "SIGNED_IN",
      signedInAt,
      signInDeviceId: deviceId,
      signInKey: `key-${String(nextKey)}`,
      deleteAfter: new Date("2027-12-11T00:00:00Z"),
      answers: {
        create: (visit.answers ?? []).map((a, position) => ({
          ...a,
          position,
        })),
      },
    },
  });
  const notification = await db.notification.create({
    data: {
      kind: "ARRIVAL",
      visitId: id,
      personId,
      toEmail: "sam.example@example.org",
    },
  });
  const message = await createComposer(db, BRANDING, () => NOW)(notification);
  if (message === null) throw new Error("expected an email");
  return Object.assign(message, {
    visitId: id,
    notificationId: notification.id,
  });
}

// Each button's label and token, from the plain text ("Label: URL").
const LINK =
  /^(.+): https:\/\/reception\.example\.org\/links\/([A-Za-z0-9_-]{43})$/gm;
const linksIn = (text: string) =>
  [...text.matchAll(LINK)].map((m) => ({ label: m[1], token: m[2] ?? "" }));

describe("the arrival email (D89)", () => {
  test("says who has arrived and where, and when in the site's zone, to the address chosen", async () => {
    const email = await arrivalFor({
      buttonType: "CHECK_IN",
      visitorName: "Alex Sample",
      visitorCompany: "Secret Company Pty Ltd",
      answers: [
        {
          fieldType: "COMPANY",
          title: "Company",
          value: "Secret Company Pty Ltd",
        },
        { fieldType: "TEXT", title: "Anything else?", value: "A private note" },
      ],
    });
    expect(email.to).toBe("sam.example@example.org");
    expect(email.subject).toBe("Alex Sample has arrived at Example North");
    expect(email.text).toContain("They signed in at 9:05 am AEST.");
    // Nothing else the visitor typed.
    for (const part of [email.text, email.html]) {
      expect(part).not.toContain("Secret Company");
      expect(part).not.toContain("A private note");
    }
  });

  test("names a delivery by its courier, with the driver's message", async () => {
    const email = await arrivalFor({
      buttonType: "DELIVERY",
      visitorName: "",
      courierName: "Example Freight",
      answers: [
        {
          fieldType: "TEXT",
          title: "Any message?",
          value: "Needs a signature",
        },
      ],
    });
    expect(email.subject).toBe(
      "A delivery from Example Freight has arrived at Example North",
    );
    expect(email.text).toContain("It came at 9:05 am AEST.");
    expect(email.text).toContain("The driver's message: Needs a signature");
  });

  test("leaves the message out when the driver gave none", async () => {
    const email = await arrivalFor({
      buttonType: "DELIVERY",
      visitorName: "",
      courierName: "Example Freight",
    });
    expect(email.text).not.toContain("driver's message");
  });

  test("keeps a name that looks like a link as plain text", async () => {
    const email = await arrivalFor({
      buttonType: "NOTIFY",
      visitorName: "www.evil.example",
    });
    expect(email.subject).not.toContain("www.evil");
    expect(email.html).not.toContain("evil.example");
  });
});

describe("the arrival email's links (D1, D99)", () => {
  test("a visitor's: Claim, Sign out, Set when they'll leave and I'm away, each its own token", async () => {
    const email = await arrivalFor({
      buttonType: "CHECK_IN",
      visitorName: "Alex Sample",
    });
    const links = linksIn(email.text);
    expect(links.map((l) => l.label)).toEqual([
      "Claim this visitor",
      "Sign them out",
      "Set when they'll leave",
      "I'm away",
    ]);
    expect(new Set(links.map((l) => l.token)).size).toBe(4);
    for (const { token } of links) {
      expect(email.html).toContain(`/links/${token}`);
    }

    const rows = await db.hostLink.findMany({
      where: { notificationId: email.notificationId },
      orderBy: { id: "asc" },
    });
    // Only each token's hash is kept.
    expect(rows.map((r) => r.tokenHash)).toEqual(
      links.map((l) => hashLinkToken(l.token)),
    );
    expect(rows.some((r) => links.some((l) => l.token === r.tokenHash))).toBe(
      false,
    );
    // The site's end of day (23:59 in Brisbane) on the visit's day.
    const endOfDay = new Date("2026-12-11T13:59:00Z");
    expect(
      rows.map((r) => [r.action, r.personId, r.visitId, r.expiresAt, r.usedAt]),
    ).toEqual([
      [
        "CLAIM",
        personId,
        email.visitId,
        new Date(NOW.getTime() + 180 * 60_000),
        null,
      ],
      ["SIGN_OUT", personId, email.visitId, endOfDay, null],
      ["SET_WINDOW", personId, email.visitId, endOfDay, null],
      [
        "MARK_AWAY",
        personId,
        null,
        new Date(NOW.getTime() + 7 * 86_400_000),
        null,
      ],
    ]);
  });

  test("a delivery's: Claim and I'm away only", async () => {
    const email = await arrivalFor({
      buttonType: "DELIVERY",
      visitorName: "",
      courierName: "Example Freight",
    });
    expect(linksIn(email.text).map((l) => l.label)).toEqual([
      "Claim this delivery",
      "I'm away",
    ]);
    expect(
      (
        await db.hostLink.findMany({
          where: { notificationId: email.notificationId },
          orderBy: { id: "asc" },
        })
      ).map((r) => r.action),
    ).toEqual(["CLAIM", "MARK_AWAY"]);
  });

  test("Claim lasts CLAIM_LINK_MINUTES", async () => {
    await db.setting.update({
      where: { key: "CLAIM_LINK_MINUTES" },
      data: { value: "15" },
    });
    try {
      const email = await arrivalFor({
        buttonType: "NOTIFY",
        visitorName: "Alex Sample",
      });
      const claim = await db.hostLink.findFirstOrThrow({
        where: { notificationId: email.notificationId, action: "CLAIM" },
      });
      expect(claim.expiresAt).toEqual(new Date(NOW.getTime() + 15 * 60_000));
    } finally {
      await db.setting.update({
        where: { key: "CLAIM_LINK_MINUTES" },
        data: { value: "180" },
      });
    }
  });
});

describe("the handled-by email (D3)", () => {
  test("says who is looking after the visitor, from when, with no links", async () => {
    const { visitId } = await arrivalFor({
      buttonType: "CHECK_IN",
      visitorName: "Alex Sample",
    });
    await db.visit.update({
      where: { id: visitId },
      data: {
        claimedByPersonId: personId,
        claimedAt: new Date("2026-12-10T23:12:00Z"),
      },
    });
    const notification = await db.notification.create({
      data: {
        kind: "HANDLED_BY_OTHER",
        visitId,
        personId,
        toEmail: "bea.example@example.org",
      },
    });
    const email = await createComposer(db, BRANDING, () => NOW)(notification);
    expect(email?.to).toBe("bea.example@example.org");
    expect(email?.subject).toBe("Sam Example is looking after Alex Sample");
    expect(email?.text).toContain(
      "Sam Example claimed them at 9:12 am AEST, at Example North, so you don't need to.",
    );
    expect(email?.text).not.toContain("/links/");
    expect(
      await db.hostLink.count({ where: { notificationId: notification.id } }),
    ).toBe(0);
  });

  test("names a delivery by its courier", async () => {
    const { visitId } = await arrivalFor({
      buttonType: "DELIVERY",
      visitorName: "",
      courierName: "Example Freight",
    });
    await db.visit.update({
      where: { id: visitId },
      data: { claimedByPersonId: personId, claimedAt: NOW },
    });
    const notification = await db.notification.create({
      data: {
        kind: "HANDLED_BY_OTHER",
        visitId,
        personId,
        toEmail: "bea.example@example.org",
      },
    });
    const email = await createComposer(db, BRANDING, () => NOW)(notification);
    expect(email?.subject).toBe(
      "Sam Example is looking after the delivery from Example Freight",
    );
    expect(email?.text).toContain("Sam Example claimed it at 9:06 am AEST");
  });
});

describe("siteTime", () => {
  test("names the zone, including daylight saving", () => {
    expect(siteTime(signedInAt, "Australia/Brisbane")).toBe("9:05 am AEST");
    expect(siteTime(signedInAt, "Australia/Sydney")).toBe("10:05 am AEDT");
    expect(siteTime(signedInAt, "Australia/Perth")).toBe("7:05 am AWST");
  });
});
