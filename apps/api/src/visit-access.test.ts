import type { SetupButton, SiteSetup } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Database } from "./db.js";
import { createLogger } from "./logger.js";
import { publishSite } from "./publish.js";
import { seedSettings } from "./settings.js";
import { exportSiteSetup, importSiteSetup } from "./site-setup.js";
import { NEW_SITE_DEFAULTS } from "./sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";
import { type VisitForAccess, visitAccess } from "./visit-access.js";

// Who sees which visits (brief 3, F2; D69): a test per row of the brief's
// table, against two published sites. Every site, person and visit is
// invented. People's emails are their first names @example.org.

const logger = createLogger({ level: "error", write: () => undefined });
// Wardens and super users, as requireStaff marks them.
const withSiteRole = new Set(["wendy@example.org", "sue@example.org"]);

let testDb: TestDatabase;
let db: Database;
const sites = { north: 0, south: 0 };
const people: Record<string, number> = {};
const departments = { engineering: 0, payroll: 0, archive: 0 };
// One visit of each kind, by what it's to.
const visits: Record<
  "hostPerson" | "payroll" | "engineering" | "contractor" | "south",
  VisitForAccess
> = {
  hostPerson: {
    siteId: 0,
    buttonId: null,
    hostPersonId: null,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  },
  payroll: {
    siteId: 0,
    buttonId: null,
    hostPersonId: null,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  },
  engineering: {
    siteId: 0,
    buttonId: null,
    hostPersonId: null,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  },
  contractor: {
    siteId: 0,
    buttonId: null,
    hostPersonId: null,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  },
  south: {
    siteId: 0,
    buttonId: null,
    hostPersonId: null,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  },
};

const accessFor = (email: string, isAdmin = false) =>
  visitAccess(db, { email, isAdmin, hasSiteRole: withSiteRole.has(email) });

// What someone may do with each visit, by its name.
async function permissions(email: string, isAdmin = false) {
  const access = await accessFor(email, isAdmin);
  return Object.fromEntries(
    Object.entries(visits).map(([name, visit]) => {
      const { canSee, canAct } = access.permissionsFor(visit);
      return [name, canAct ? "act" : canSee ? "see" : "none"];
    }),
  );
}

const button = (
  more: Partial<SetupButton> &
    Pick<SetupButton, "type" | "internalName" | "label">,
): SetupButton => ({
  isActive: true,
  description: "For visitors",
  iconPreset: null,
  hostScope: null,
  defaultVisitMinutes: null,
  thanksHeader: "Thanks",
  thanksBody: "Take a seat.",
  returningVisitors: false,
  deliveryDirections: null,
  fields: [
    {
      type: "FULL_NAME",
      title: "Your full name",
      placeholder: null,
      required: true,
      isActive: true,
    },
  ],
  couriers: [],
  recipients: [],
  ...more,
});

// Imports a site's buttons and departments (people by email), keeping its
// settings, and publishes it unless told not to.
async function setUp(
  siteId: number,
  buttons: SetupButton[],
  setupDepartments: SiteSetup["departments"] = [],
  { publish = true } = {},
) {
  const current = await exportSiteSetup(db, siteId);
  const result = await importSiteSetup(
    db,
    siteId,
    { ...current, buttons, departments: setupDepartments },
    "admin@example.org",
    { apply: true },
  );
  expect(result.saved).toBe(true);
  if (publish) await publishSite(db, siteId, "admin@example.org");
}

const buttonId = async (internalName: string) =>
  (await db.button.findFirstOrThrow({ where: { internalName } })).id;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = async (hrtId: number, name: string) =>
    (
      await db.location.create({
        data: {
          hrtId,
          name,
          state: "QLD",
          timezone: "Australia/Brisbane",
          isActive: true,
          syncedAt,
        },
      })
    ).id;
  const north = await location(1, "Example North");
  const south = await location(2, "Example South");
  const site = async (locationId: number, displayName: string) =>
    (
      await db.site.create({
        data: {
          ...NEW_SITE_DEFAULTS,
          locationId,
          displayName,
          timezone: "Australia/Brisbane",
        },
      })
    ).id;
  sites.north = await site(north, "Example North");
  sites.south = await site(south, "Example South");

  const department = async (hrtId: number, name: string) =>
    (
      await db.department.create({
        data: { hrtId, name, level: 1, isActive: true, syncedAt },
      })
    ).id;
  departments.engineering = await department(10, "Engineering");
  departments.payroll = await department(11, "Payroll");
  departments.archive = await department(12, "Archive");

  let hrtId = 100;
  const person = async (
    firstName: string,
    locationId: number,
    more: {
      emailOverride?: string;
      isActive?: boolean;
      backup?: string;
    } = {},
  ) => {
    hrtId += 1;
    people[firstName.toLowerCase()] = (
      await db.person.create({
        data: {
          hrtId,
          firstName,
          lastName: "Example",
          legalFirstName: firstName,
          legalLastName: "Example",
          title: "Staff",
          departmentId: departments.engineering,
          locationId,
          isActive: more.isActive ?? true,
          derivedEmail: `${firstName.toLowerCase()}@example.org`,
          emailOverride: more.emailOverride ?? null,
          backupPersonId:
            more.backup === undefined ? null : people[more.backup],
          syncedAt,
        },
      })
    ).id;
  };
  await person("Wendy", north);
  await person("Sue", south);
  await person("Bea", north);
  await person("Bob", north, { backup: "bea" });
  await person("Rita", north, { backup: "bob" });
  await person("Olly", south, { emailOverride: "Oliver.Override@Example.org" });
  await person("Fiona", north);
  await person("Carol", north);
  await person("Mia", north);
  await person("Max", south);
  await person("Hana", north);
  await person("Otto", north);
  await person("Dan", north);
  await person("Hal", south);
  await person("Sam", south);
  await person("Nora", north);
  await person("Ivy", north);
  for (const [departmentId, manager] of [
    [departments.payroll, "mia"],
    [departments.payroll, "max"],
    [departments.engineering, "carol"],
    [departments.archive, "hana"],
  ] as const) {
    await db.departmentManager.create({
      data: { departmentId, personId: people[manager] ?? 0, syncedAt },
    });
  }

  const northButtons = [
    button({
      type: "CHECK_IN",
      internalName: "Visitors",
      label: "Visiting",
      hostScope: "BOTH",
      fields: [
        {
          type: "FULL_NAME",
          title: "Your full name",
          placeholder: null,
          required: true,
          isActive: true,
        },
        {
          type: "HOST",
          title: "Who are you here to see?",
          placeholder: null,
          required: true,
          isActive: true,
        },
      ],
      recipients: [
        { kind: "PERSON", email: "fiona@example.org", role: "FALLBACK" },
      ],
    }),
    button({
      type: "NOTIFY",
      internalName: "Contractors",
      label: "Contractor",
      recipients: [
        { kind: "PERSON", email: "rita@example.org", role: "RECIPIENT" },
        {
          kind: "PERSON",
          email: "oliver.override@example.org",
          role: "RECIPIENT",
        },
        { kind: "PERSON", email: "ivy@example.org", role: "RECIPIENT" },
      ],
    }),
    button({
      type: "NOTIFY",
      isActive: false,
      internalName: "Old contractors",
      label: "Old",
      recipients: [
        { kind: "PERSON", email: "otto@example.org", role: "RECIPIENT" },
      ],
    }),
  ];
  const northDepartments = [{ name: "Archive", hidden: true }];
  await setUp(sites.north, northButtons, northDepartments);
  // Dan is added to the draft only, after publishing: to the same buttons,
  // so the visits below link to published ones.
  const published = await exportSiteSetup(db, sites.north);
  await setUp(
    sites.north,
    published.buttons.map((b) =>
      b.internalName === "Contractors"
        ? {
            ...b,
            recipients: [
              ...b.recipients,
              {
                kind: "PERSON",
                email: "dan@example.org",
                role: "RECIPIENT" as const,
              },
            ],
          }
        : b,
    ),
    published.departments,
    { publish: false },
  );
  await setUp(sites.south, [
    button({
      type: "NOTIFY",
      internalName: "South visitors",
      label: "Visiting",
      recipients: [
        { kind: "PERSON", email: "sam@example.org", role: "RECIPIENT" },
      ],
    }),
  ]);

  // A recipient HRT has since made inactive.
  await db.person.update({
    where: { id: people.ivy ?? 0 },
    data: { isActive: false },
  });

  const visitors = await buttonId("Visitors");
  visits.hostPerson = {
    siteId: sites.north,
    buttonId: visitors,
    hostPersonId: people.hal ?? 0,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  };
  visits.payroll = {
    siteId: sites.north,
    buttonId: visitors,
    hostPersonId: null,
    hostDepartmentId: departments.payroll,
    claimedByPersonId: null,
    notifications: [],
  };
  visits.engineering = {
    siteId: sites.north,
    buttonId: visitors,
    hostPersonId: null,
    hostDepartmentId: departments.engineering,
    claimedByPersonId: null,
    notifications: [],
  };
  visits.contractor = {
    siteId: sites.north,
    buttonId: await buttonId("Contractors"),
    hostPersonId: null,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  };
  visits.south = {
    siteId: sites.south,
    buttonId: await buttonId("South visitors"),
    hostPersonId: null,
    hostDepartmentId: null,
    claimedByPersonId: null,
    notifications: [],
  };
});
afterAll(async () => {
  await testDb.close();
});

describe("admins (ADMIN_EMAILS)", () => {
  test("see and act on every visit at every site", async () => {
    expect(await permissions("admin@example.org", true)).toEqual({
      hostPerson: "act",
      payroll: "act",
      engineering: "act",
      contractor: "act",
      south: "act",
    });
    const access = await accessFor("admin@example.org", true);
    expect(access.seesAllAt(sites.north)).toBe(true);
    expect(access.seesAllAt(sites.south)).toBe(true);
  });
});

describe("wardens (WARDEN_EMAILS)", () => {
  test("see and act on every visit at their HRT location's site, and nothing at another", async () => {
    expect(await permissions("wendy@example.org")).toEqual({
      hostPerson: "act",
      payroll: "act",
      engineering: "act",
      contractor: "act",
      south: "none",
    });
    const access = await accessFor("wendy@example.org");
    expect(access.seesAllAt(sites.north)).toBe(true);
    expect(access.seesAllAt(sites.south)).toBe(false);
  });
});

describe("super users (SUPER_USER_EMAILS)", () => {
  test("see and act on every visit at their HRT location's site, and nothing at another", async () => {
    expect(await permissions("sue@example.org")).toEqual({
      hostPerson: "none",
      payroll: "none",
      engineering: "none",
      contractor: "none",
      south: "act",
    });
    expect((await accessFor("sue@example.org")).seesAllAt(sites.south)).toBe(
      true,
    );
  });
});

describe("anyone on the receiving end of a site's notifications", () => {
  test("a published button's recipient sees the site's visits, acting only on those they're responsible for", async () => {
    expect(await permissions("rita@example.org")).toEqual({
      hostPerson: "see",
      payroll: "see",
      engineering: "see",
      contractor: "act",
      south: "none",
    });
    expect((await accessFor("rita@example.org")).seesAllAt(sites.north)).toBe(
      true,
    );
  });

  test("so does everyone down their backup chain", async () => {
    for (const email of ["bob@example.org", "bea@example.org"]) {
      expect(await permissions(email)).toMatchObject({
        hostPerson: "see",
        contractor: "act",
        south: "none",
      });
    }
  });

  test("a fallback group, and the HRT managers based at the site of a department on its kiosk (D84)", async () => {
    // The fallback group of the button every north visit but one used.
    expect(await permissions("fiona@example.org")).toEqual({
      hostPerson: "act",
      payroll: "act",
      engineering: "act",
      contractor: "see",
      south: "none",
    });
    expect(await permissions("carol@example.org")).toEqual({
      hostPerson: "see",
      payroll: "see",
      engineering: "act",
      contractor: "see",
      south: "none",
    });
    expect(await permissions("mia@example.org")).toEqual({
      hostPerson: "see",
      payroll: "act",
      engineering: "see",
      contractor: "see",
      south: "none",
    });
  });

  test("matches someone by the dashboard's email override", async () => {
    expect(await permissions("oliver.override@example.org")).toMatchObject({
      hostPerson: "see",
      contractor: "act",
    });
    // Not by HRT's rule, which the override replaces.
    expect(await permissions("olly@example.org")).toMatchObject({
      contractor: "none",
    });
  });

  test("follows the published setup: not an inactive button's recipient, a hidden department's manager, or someone added to the draft", async () => {
    for (const email of [
      "otto@example.org",
      "hana@example.org",
      "dan@example.org",
    ]) {
      const access = await accessFor(email);
      expect(access.seesAllAt(sites.north)).toBe(false);
      expect(await permissions(email)).toEqual({
        hostPerson: "none",
        payroll: "none",
        engineering: "none",
        contractor: "none",
        south: "none",
      });
    }
  });
});

describe("anyone a visit is addressed to or who is responsible for it", () => {
  test("the host picked sees and acts on that visit, at a site they aren't based at", async () => {
    expect(await permissions("hal@example.org")).toEqual({
      hostPerson: "act",
      payroll: "none",
      engineering: "none",
      contractor: "none",
      south: "none",
    });
    expect((await accessFor("hal@example.org")).seesAllAt(sites.north)).toBe(
      false,
    );
  });

  test("not a department's HRT managers based at another site (D86)", async () => {
    expect(await permissions("max@example.org")).toEqual({
      hostPerson: "none",
      // Max manages Payroll from the south site, so a visit to Payroll at
      // the north site isn't Max's.
      payroll: "none",
      engineering: "none",
      contractor: "none",
      // Payroll is on the south site's kiosk too, where Max is based, so
      // Max receives there.
      south: "see",
    });
  });

  test("the recipients of the button it used", async () => {
    expect(await permissions("sam@example.org")).toMatchObject({
      contractor: "none",
      south: "act",
    });
  });
});

describe("who is responsible once emails go out (D96)", () => {
  // A visit to Hal, who was away, so Bea was told in Hal's place, and
  // Fiona, the fallback group, too.
  const told = () => ({
    ...visits.hostPerson,
    notifications: [
      { personId: people.bea ?? 0 },
      { personId: people.fiona ?? 0 },
    ],
  });

  test("the people told act on it, not those the setup names who weren't told", async () => {
    const visit = told();
    const can = async (email: string) =>
      (await accessFor(email)).permissionsFor(visit);
    expect(await can("bea@example.org")).toEqual({
      canSee: true,
      canAct: true,
    });
    expect(await can("fiona@example.org")).toEqual({
      canSee: true,
      canAct: true,
    });
    // Hal, the host picked, wasn't told, and doesn't receive at the site.
    expect(await can("hal@example.org")).toEqual({
      canSee: false,
      canAct: false,
    });
    // Bob, whose backup Bea is, receives at the site, so only sees it.
    expect(await can("bob@example.org")).toEqual({
      canSee: true,
      canAct: false,
    });
  });

  test("once claimed, only the claimer acts on it; the others told still see it", async () => {
    const visit = { ...told(), claimedByPersonId: people.bea ?? 0 };
    const can = async (email: string) =>
      (await accessFor(email)).permissionsFor(visit);
    expect(await can("bea@example.org")).toEqual({
      canSee: true,
      canAct: true,
    });
    expect(await can("fiona@example.org")).toEqual({
      canSee: true,
      canAct: false,
    });
    // Wardens at the site and admins still act on it.
    expect(await can("wendy@example.org")).toEqual({
      canSee: true,
      canAct: true,
    });
    expect(
      (await accessFor("nora@example.org", true)).permissionsFor(visit),
    ).toEqual({ canSee: true, canAct: true });
  });

  test("someone told sees it at a site where they don't receive, and loses only acting once another claims it", async () => {
    const visit = {
      ...visits.hostPerson,
      notifications: [
        { personId: people.hal ?? 0 },
        { personId: people.bea ?? 0 },
      ],
    };
    const hal = await accessFor("hal@example.org");
    expect(hal.permissionsFor(visit)).toEqual({ canSee: true, canAct: true });
    expect(
      hal.permissionsFor({ ...visit, claimedByPersonId: people.bea ?? 0 }),
    ).toEqual({ canSee: true, canAct: false });
  });

  test("a visit nobody was told of keeps the derived rule", async () => {
    // As the tests above for brief 3's visits: Hal, the host picked, acts.
    const hal = await accessFor("hal@example.org");
    expect(hal.permissionsFor(visits.hostPerson)).toEqual({
      canSee: true,
      canAct: true,
    });
  });
});

describe("nobody else", () => {
  test("sees any visit: not staff named nowhere, not someone HRT has made inactive, not an email HRT doesn't know", async () => {
    for (const email of [
      "nora@example.org",
      "ivy@example.org",
      "stranger@example.org",
    ]) {
      expect(Object.values(await permissions(email))).toEqual([
        "none",
        "none",
        "none",
        "none",
        "none",
      ]);
    }
  });
});

describe("recipients of each kind (D85)", () => {
  test("a department's HRT managers based at the site (D86), and those with a job title there", async () => {
    const syncedAt = new Date("2026-12-01T00:00:00Z");
    const location = async (hrtId: number, name: string) =>
      (
        await db.location.create({
          data: {
            hrtId,
            name,
            state: "QLD",
            timezone: "Australia/Brisbane",
            isActive: true,
            syncedAt,
          },
        })
      ).id;
    const west = await location(3, "Example West");
    // A location with no site, so Gus, a Stores manager based there,
    // receives nowhere.
    const depot = await location(4, "Example Depot");
    const westSite = (
      await db.site.create({
        data: {
          ...NEW_SITE_DEFAULTS,
          locationId: west,
          displayName: "Example West",
          timezone: "Australia/Brisbane",
        },
      })
    ).id;
    const stores = (
      await db.department.create({
        data: { hrtId: 13, name: "Stores", level: 1, isActive: true, syncedAt },
      })
    ).id;
    const person = async (
      hrtId: number,
      firstName: string,
      locationId: number,
      title: string,
    ) =>
      (
        await db.person.create({
          data: {
            hrtId,
            firstName,
            lastName: "Example",
            legalFirstName: firstName,
            legalLastName: "Example",
            title,
            departmentId: stores,
            locationId,
            isActive: true,
            derivedEmail: `${firstName.toLowerCase()}@example.org`,
            syncedAt,
          },
        })
      ).id;
    const gus = await person(201, "Gus", depot, "Stores Manager");
    const hal = await person(204, "Hal", west, "Stores Supervisor");
    await person(202, "Wren", west, "Gatehouse Officer");
    const { locationId: north } = await db.site.findUniqueOrThrow({
      where: { id: sites.north },
    });
    await person(203, "Nell", north, "Gatehouse Officer");
    for (const personId of [gus, hal]) {
      await db.departmentManager.create({
        data: { departmentId: stores, personId, syncedAt },
      });
    }
    await setUp(westSite, [
      button({
        type: "NOTIFY",
        internalName: "West callers",
        label: "Calling in",
        recipients: [
          {
            kind: "DEPARTMENT_MANAGERS",
            department: "Stores",
            role: "RECIPIENT",
          },
          {
            kind: "JOB_TITLE",
            jobTitle: "gatehouse officer",
            role: "RECIPIENT",
          },
        ],
      }),
    ]);
    const visit: VisitForAccess = {
      siteId: westSite,
      buttonId: await buttonId("West callers"),
      hostPersonId: null,
      hostDepartmentId: null,
      claimedByPersonId: null,
      notifications: [],
    };

    for (const email of ["hal@example.org", "wren@example.org"]) {
      const access = await accessFor(email);
      expect(access.seesAllAt(westSite)).toBe(true);
      expect(access.permissionsFor(visit)).toEqual({
        canSee: true,
        canAct: true,
      });
    }
    // A manager of the same department based elsewhere, and the same
    // title at another site, don't reach here.
    for (const email of ["gus@example.org", "nell@example.org"]) {
      const access = await accessFor(email);
      expect(access.seesAllAt(westSite)).toBe(false);
      expect(access.permissionsFor(visit)).toEqual({
        canSee: false,
        canAct: false,
      });
    }
  });
});
