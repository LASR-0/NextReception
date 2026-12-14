import type { SetupButton, SetupRecipient } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Database } from "./db.js";
import { createLogger } from "./logger.js";
import { publishSite } from "./publish.js";
import {
  type RoutingDirectory,
  type RoutingPerson,
  type VisitToRoute,
  dayIn,
  followChain,
  routeVisit,
  routeWithDirectory,
  walkChain,
} from "./routing.js";
import { seedSettings } from "./settings.js";
import { exportSiteSetup, importSiteSetup } from "./site-setup.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// Who is told about a visit (brief 4, C1; D88). First against a directory
// built in memory, then against a published site. Every person, place and
// address is invented.

const HERE = 1;
const ELSEWHERE = 2;

function directoryOf(
  people: (Partial<RoutingPerson> & { id: number; name: string })[],
  departments: { id: number; name: string; managers: number[] }[] = [],
): RoutingDirectory {
  const map = new Map<number, RoutingPerson>();
  const byEmail = new Map<string, number[]>();
  for (const p of people) {
    const person: RoutingPerson = {
      firstName: p.name.split(" ")[0] ?? p.name,
      isActive: true,
      email: `${p.name.split(" ")[0]?.toLowerCase() ?? "x"}@example.org`,
      backupPersonId: null,
      locationId: HERE,
      title: "staff",
      away: false,
      awayUntil: null,
      ...p,
    };
    map.set(p.id, person);
    if (person.email !== null) {
      byEmail.set(person.email, [...(byEmail.get(person.email) ?? []), p.id]);
    }
  }
  return {
    people: map,
    byEmail,
    departments: new Map(
      departments.map((d) => [d.id, { ...d, isActive: true }]),
    ),
  };
}

const visitTo = (more: Partial<VisitToRoute>): VisitToRoute => ({
  buttonType: "CHECK_IN",
  hostPersonId: null,
  hostDepartmentId: null,
  courierRouting: null,
  ...more,
});

const buttonWith = (recipients: SetupRecipient[]): SetupButton =>
  ({ recipients, couriers: [] }) as unknown as SetupButton;

const fallback = (email: string): SetupRecipient => ({
  kind: "PERSON",
  email,
  role: "FALLBACK",
});
const listed = (email: string): SetupRecipient => ({
  kind: "PERSON",
  email,
  role: "RECIPIENT",
});

const told = (route: ReturnType<typeof routeWithDirectory>) =>
  route.recipients.map((r) => [r.email, r.routeNote]);

describe("who comes first", () => {
  const directory = directoryOf(
    [
      { id: 1, name: "Sam Example" },
      { id: 2, name: "Mia Example" },
      { id: 3, name: "Max Example", locationId: ELSEWHERE },
      { id: 4, name: "Ops Example", title: "operations manager" },
      {
        id: 5,
        name: "Opal Example",
        title: "operations manager",
        locationId: ELSEWHERE,
      },
      { id: 6, name: "Fay Example" },
    ],
    [{ id: 10, name: "Workshop", managers: [2, 3] }],
  );

  test("a sign-in tells the host picked", () => {
    const route = routeWithDirectory(
      directory,
      visitTo({ hostPersonId: 1 }),
      buttonWith([fallback("fay@example.org")]),
      HERE,
    );
    expect(told(route)).toEqual([["sam@example.org", "The host picked"]]);
    expect(route.usedFallback).toBe(false);
  });

  test("a department picked tells its managers at the site only (D86)", () => {
    expect(
      told(
        routeWithDirectory(
          directory,
          visitTo({ hostDepartmentId: 10 }),
          undefined,
          HERE,
        ),
      ),
    ).toEqual([
      ["mia@example.org", "A manager of Workshop, the department picked"],
    ]);
  });

  test("a notify button tells its people, a department's managers and a job title, at the site (D85)", () => {
    const route = routeWithDirectory(
      directory,
      visitTo({ buttonType: "NOTIFY" }),
      buttonWith([
        listed("sam@example.org"),
        {
          kind: "DEPARTMENT_MANAGERS",
          department: "workshop",
          role: "RECIPIENT",
        },
        {
          kind: "JOB_TITLE",
          jobTitle: "Operations Manager",
          role: "RECIPIENT",
        },
        fallback("fay@example.org"),
      ]),
      HERE,
    );
    expect(route.recipients.map((r) => r.email)).toEqual([
      "sam@example.org",
      "mia@example.org",
      "ops@example.org",
    ]);
    expect(route.usedFallback).toBe(false);
  });

  test("a delivery follows its courier: dispatch tells the list, a person courier the person picked (D66)", () => {
    const button = buttonWith([listed("sam@example.org")]);
    expect(
      told(
        routeWithDirectory(
          directory,
          visitTo({ buttonType: "DELIVERY", courierRouting: "DISPATCH" }),
          button,
          HERE,
        ),
      ),
    ).toEqual([["sam@example.org", "On the button's list"]]);
    expect(
      told(
        routeWithDirectory(
          directory,
          visitTo({
            buttonType: "DELIVERY",
            courierRouting: "RECIPIENT",
            hostPersonId: 6,
          }),
          button,
          HERE,
        ),
      ),
    ).toEqual([["fay@example.org", "The host picked"]]);
  });

  test("tells each person once, however many routes reach them", () => {
    const route = routeWithDirectory(
      directory,
      visitTo({ buttonType: "NOTIFY" }),
      buttonWith([
        listed("mia@example.org"),
        {
          kind: "DEPARTMENT_MANAGERS",
          department: "Workshop",
          role: "RECIPIENT",
        },
      ]),
      HERE,
    );
    expect(route.recipients.map((r) => r.personId)).toEqual([2]);
  });
});

describe("backup chains and the fallback group", () => {
  test("someone away is replaced by their backup, and so on down the chain", () => {
    const directory = directoryOf([
      { id: 1, name: "Sam Example", away: true, backupPersonId: 2 },
      { id: 2, name: "Bob Example", isActive: false, backupPersonId: 3 },
      { id: 3, name: "Bea Example", email: null, backupPersonId: 4 },
      { id: 4, name: "Ivy Example" },
    ]);
    const route = routeWithDirectory(
      directory,
      visitTo({ hostPersonId: 1 }),
      undefined,
      HERE,
    );
    expect(told(route)).toEqual([
      [
        "ivy@example.org",
        "The host picked, in place of Sam Example (away) and Bob Example (no longer active in HRT) and Bea Example (no email address)",
      ],
    ]);
    expect(route.recipients[0]?.firstName).toBe("Ivy");
  });

  test("a chain that loops sends to the fallback group, skipping anyone away, without their chains", () => {
    const directory = directoryOf([
      { id: 1, name: "Sam Example", away: true, backupPersonId: 2 },
      { id: 2, name: "Bob Example", away: true, backupPersonId: 1 },
      { id: 3, name: "Fay Example" },
      { id: 4, name: "Fred Example", away: true, backupPersonId: 5 },
      { id: 5, name: "Finn Example" },
    ]);
    const route = routeWithDirectory(
      directory,
      visitTo({ hostPersonId: 1 }),
      buttonWith([fallback("fay@example.org"), fallback("fred@example.org")]),
      HERE,
    );
    expect(told(route)).toEqual([
      [
        "fay@example.org",
        "In the fallback group, as someone to be told couldn't be reached",
      ],
    ]);
    expect(route.usedFallback).toBe(true);
  });

  test("a chain that runs out, or a first choice that stands for nobody, also uses the fallback group", () => {
    const directory = directoryOf(
      [
        { id: 1, name: "Sam Example", away: true },
        { id: 3, name: "Fay Example" },
      ],
      [{ id: 10, name: "Workshop", managers: [] }],
    );
    const button = buttonWith([fallback("fay@example.org")]);
    for (const visit of [
      visitTo({ hostPersonId: 1 }),
      visitTo({ hostDepartmentId: 10 }),
      visitTo({ buttonType: "NOTIFY" }),
    ]) {
      const route = routeWithDirectory(directory, visit, button, HERE);
      expect(route.recipients.map((r) => r.email)).toEqual(["fay@example.org"]);
      expect(route.usedFallback).toBe(true);
    }
  });

  test("reaches nobody when the fallback group is empty or everyone in it is away (D88 d)", () => {
    const directory = directoryOf([
      { id: 1, name: "Sam Example", away: true },
      { id: 3, name: "Fay Example", away: true },
    ]);
    for (const button of [
      undefined,
      buttonWith([fallback("fay@example.org")]),
    ]) {
      expect(
        routeWithDirectory(
          directory,
          visitTo({ hostPersonId: 1 }),
          button,
          HERE,
        ).recipients,
      ).toEqual([]);
    }
  });

  test("followChain gives the people passed by, or null for a loop", () => {
    const directory = directoryOf([
      { id: 1, name: "Sam Example", away: true, backupPersonId: 1 },
      { id: 2, name: "Bob Example" },
    ]);
    expect(followChain(directory, 1)).toBeNull();
    expect(followChain(directory, 2)).toMatchObject({
      person: { id: 2 },
      passed: [],
    });
  });
});

describe("walkChain", () => {
  const walked = (walk: ReturnType<typeof walkChain>) => ({
    steps: walk.steps.map((s) => [s.person.id, s.unavailable]),
    end: walk.end,
    loopsTo: walk.loopsTo,
  });

  test("gives each person in turn, why they were passed by, and who is told", () => {
    // The chain routing follows in "someone away is replaced by their backup".
    const directory = directoryOf([
      { id: 1, name: "Sam Example", away: true, backupPersonId: 2 },
      { id: 2, name: "Bob Example", isActive: false, backupPersonId: 3 },
      { id: 3, name: "Bea Example", email: null, backupPersonId: 4 },
      { id: 4, name: "Ivy Example" },
    ]);
    expect(walked(walkChain(directory, 1))).toEqual({
      steps: [
        [1, "AWAY"],
        [2, "INACTIVE"],
        [3, "NO_EMAIL"],
        [4, null],
      ],
      end: "TOLD",
      loopsTo: null,
    });
  });

  test("names the person a loop comes back to, and a chain that runs out", () => {
    const directory = directoryOf([
      { id: 1, name: "Sam Example", away: true, backupPersonId: 2 },
      { id: 2, name: "Bob Example", away: true, backupPersonId: 3 },
      { id: 3, name: "Bea Example", away: true, backupPersonId: 2 },
      { id: 4, name: "Ivy Example", away: true },
    ]);
    expect(walked(walkChain(directory, 1))).toEqual({
      steps: [
        [1, "AWAY"],
        [2, "AWAY"],
        [3, "AWAY"],
      ],
      end: "LOOP",
      loopsTo: 2,
    });
    expect(walked(walkChain(directory, 4))).toEqual({
      steps: [[4, "AWAY"]],
      end: "RUNS_OUT",
      loopsTo: null,
    });
    expect(walked(walkChain(directory, 99))).toEqual({
      steps: [],
      end: "RUNS_OUT",
      loopsTo: null,
    });
  });
});

describe("dayIn", () => {
  test("gives the date in the zone, not UTC's", () => {
    const at = new Date("2026-12-10T15:00:00Z");
    expect(dayIn("Australia/Brisbane", at)).toBe("2026-12-11");
    expect(dayIn("Australia/Perth", at)).toBe("2026-12-10");
  });
});

describe("routeVisit, against a published site", () => {
  const logger = createLogger({ level: "error", write: () => undefined });
  let testDb: TestDatabase;
  let db: Database;
  let siteId = 0;
  const people: Record<string, number> = {};
  let buttonIds: Record<string, number> = {};
  let couriers: Record<string, number> = {};

  beforeAll(async () => {
    testDb = await migratedDatabase();
    db = testDb.db;
    await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
    const syncedAt = new Date("2026-12-01T00:00:00Z");
    const location = await db.location.create({
      data: {
        hrtId: 1,
        name: "Example West",
        state: "WA",
        timezone: "Australia/Perth",
        isActive: true,
        syncedAt,
      },
    });
    siteId = (
      await db.site.create({
        data: {
          ...NEW_SITE_DEFAULTS,
          locationId: location.id,
          displayName: "Example West",
          timezone: "Australia/Perth",
        },
      })
    ).id;
    const department = await db.department.create({
      data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
    });
    let hrtId = 100;
    for (const [first, more] of [
      ["Sam", { emailOverride: "Sam.Override@Example.org" }],
      ["Bea", {}],
      ["Fay", {}],
      ["Dan", {}],
    ] as const) {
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
            locationId: location.id,
            isActive: true,
            derivedEmail: `${first.toLowerCase()}@example.org`,
            ...more,
            syncedAt,
          },
        })
      ).id;
    }
    await db.person.update({
      where: { id: people.Sam ?? 0 },
      data: { backupPersonId: people.Bea ?? 0 },
    });
    // Sam is away on 11 December in Perth.
    await db.awayPeriod.create({
      data: {
        personId: people.Sam ?? 0,
        firstDay: "2026-12-11",
        lastDay: "2026-12-11",
        setVia: "DASHBOARD",
        setBy: "sam.override@example.org",
      },
    });

    const base = {
      isActive: true,
      description: "For visitors",
      iconPreset: null,
      defaultVisitMinutes: null,
      thanksHeader: "Thanks",
      thanksBody: "Take a seat.",
      returningVisitors: false,
      deliveryDirections: null,
    };
    const current = await exportSiteSetup(db, siteId);
    const result = await importSiteSetup(
      db,
      siteId,
      {
        ...current,
        buttons: [
          {
            ...base,
            type: "CHECK_IN",
            internalName: "Visitors",
            label: "Visiting",
            hostScope: "BOTH",
            fields: [
              {
                type: "FULL_NAME",
                title: "Your name",
                placeholder: null,
                required: true,
                isActive: true,
              },
              {
                type: "HOST",
                title: "Who are you seeing?",
                placeholder: null,
                required: true,
                isActive: true,
              },
            ],
            couriers: [],
            recipients: [fallback("fay@example.org")],
          },
          {
            ...base,
            type: "DELIVERY",
            internalName: "Deliveries",
            label: "Delivery",
            hostScope: "PEOPLE",
            deliveryDirections: "Leave it at the desk.",
            fields: [
              {
                type: "COURIER",
                title: "Who are you with?",
                placeholder: null,
                required: true,
                isActive: true,
              },
              {
                type: "HOST",
                title: "Who is it for?",
                placeholder: null,
                required: false,
                isActive: true,
              },
            ],
            couriers: [
              { name: "Example Freight", routing: "DISPATCH", isActive: true },
              { name: "Example Post", routing: "RECIPIENT", isActive: true },
            ],
            recipients: [listed("dan@example.org")],
          },
        ],
      },
      "admin@example.org",
      { apply: true },
    );
    expect(result.saved).toBe(true);
    await publishSite(db, siteId, "admin@example.org");
    buttonIds = Object.fromEntries(
      (await db.button.findMany()).map((b) => [b.internalName, b.id]),
    );
    couriers = Object.fromEntries(
      (await db.deliveryCompany.findMany()).map((c) => [c.name, c.id]),
    );
  });
  afterAll(async () => {
    await testDb.close();
  });

  const route = (more: Partial<Parameters<typeof routeVisit>[1]>, now: Date) =>
    routeVisit(
      db,
      {
        siteId,
        buttonId: buttonIds.Visitors ?? 0,
        buttonType: "CHECK_IN",
        hostPersonId: null,
        hostDepartmentId: null,
        deliveryCompanyId: null,
        ...more,
      },
      now,
    );

  test("uses the override address, and the away period in the person's own zone", async () => {
    // 10 December, 23:00 in Perth: not away yet.
    const before = await route(
      { hostPersonId: people.Sam ?? 0 },
      new Date("2026-12-10T15:00:00Z"),
    );
    expect(before.recipients.map((r) => r.email)).toEqual([
      "sam.override@example.org",
    ]);
    // 11 December in Perth: away, so their backup.
    const during = await route(
      { hostPersonId: people.Sam ?? 0 },
      new Date("2026-12-11T02:00:00Z"),
    );
    expect(during.recipients).toEqual([
      {
        personId: people.Bea,
        email: "bea@example.org",
        firstName: "Bea",
        routeNote: "The host picked, in place of Sam Example (away)",
      },
    ]);
  });

  test("routes a delivery by its courier as published", async () => {
    const now = new Date("2026-12-10T02:00:00Z");
    const delivery = {
      buttonId: buttonIds.Deliveries ?? 0,
      buttonType: "DELIVERY" as const,
    };
    expect(
      (
        await route(
          { ...delivery, deliveryCompanyId: couriers["Example Freight"] ?? 0 },
          now,
        )
      ).recipients.map((r) => r.email),
    ).toEqual(["dan@example.org"]);
    expect(
      (
        await route(
          {
            ...delivery,
            deliveryCompanyId: couriers["Example Post"] ?? 0,
            hostPersonId: people.Fay ?? 0,
          },
          now,
        )
      ).recipients.map((r) => r.email),
    ).toEqual(["fay@example.org"]);
  });

  test("falls back to the published fallback group", async () => {
    await db.person.update({
      where: { id: people.Bea ?? 0 },
      data: { isActive: false },
    });
    const route2 = await route(
      { hostPersonId: people.Sam ?? 0 },
      new Date("2026-12-11T02:00:00Z"),
    );
    expect(route2.recipients.map((r) => r.email)).toEqual(["fay@example.org"]);
    expect(route2.usedFallback).toBe(true);
    await db.person.update({
      where: { id: people.Bea ?? 0 },
      data: { isActive: true },
    });
  });
});
