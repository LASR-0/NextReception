import { type SaveButtonRequest, SiteSetup } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createButton } from "./buttons.js";
import type { Database } from "./db.js";
import { exportSiteSetup } from "./site-setup.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// Exporting a site's setup (brief 2, F2) from a site set up here. Every
// name and address is invented.

let testDb: TestDatabase;
let db: Database;
beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
});
afterAll(async () => {
  await testDb.close();
});

const syncedAt = new Date("2026-12-01T00:00:00Z");
let nextHrtId = 100;
const hrtId = () => (nextHrtId += 1);
const actor = "admin@example.org";

async function setUp() {
  const location = await db.location.create({
    data: {
      hrtId: hrtId(),
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  const site = await db.site.create({
    data: {
      locationId: location.id,
      displayName: "Example North",
      timezone: "Australia/Brisbane",
      endOfDaySignOut: "23:59",
      signOutReminderAt: "17:00",
      welcomeText: "Welcome",
      buttonScreenText: "What brings you in?",
      layout: "TEXT_LOGO",
      startButtonLabel: "Sign in",
      themeMode: "DARK",
      collectionNotice: "We collect your name.\nAsk us why.",
      returningVisitorDays: 30,
      showSignOutButton: true,
      wakeEnabled: false,
      idleTimeoutSeconds: 60,
      receptionPhone: "07 0000 0000",
    },
  });
  const department = (name: string, isActive = true) =>
    db.department.create({
      data: { hrtId: hrtId(), name, level: 0, isActive, syncedAt },
    });
  const workshop = await department("Workshop");
  const accounts = await department("Accounts");
  const closed = await department("Closed", false);
  const person = (firstName: string, emailOverride: string | null = null) =>
    db.person.create({
      data: {
        hrtId: hrtId(),
        firstName,
        lastName: "Example",
        legalFirstName: firstName,
        legalLastName: "Example",
        title: "Technician",
        departmentId: workshop.id,
        locationId: location.id,
        isActive: true,
        derivedEmail: `${firstName}.Example@example.org`,
        emailOverride,
        syncedAt,
      },
    });
  const sam = await person("Sam");
  const alex = await person("Alex", "front.desk@example.org");

  for (const [departmentId, personId] of [
    [workshop.id, sam.id],
    [workshop.id, alex.id],
    [closed.id, sam.id],
  ] as const) {
    await db.departmentContact.create({
      data: { siteId: site.id, departmentId, personId },
    });
  }
  for (const departmentId of [accounts.id, closed.id]) {
    await db.siteHiddenDepartment.create({
      data: { siteId: site.id, departmentId },
    });
  }

  const base = {
    internalName: "Visitor",
    label: "Visiting someone",
    description: "Find the person you're seeing",
    iconPreset: "PERSON",
    hostScope: null,
    defaultVisitMinutes: null,
    thanksHeader: "Thanks",
    thanksBody: "Please take a seat.",
    returningVisitors: false,
    deliveryDirections: null,
    fields: [],
    couriers: [],
    recipients: [],
  } satisfies Omit<SaveButtonRequest, "type">;
  const checkIn = await createButton(
    db,
    site.id,
    {
      ...base,
      type: "CHECK_IN",
      hostScope: "PEOPLE",
      defaultVisitMinutes: 60,
      returningVisitors: true,
      fields: [
        {
          type: "EMAIL",
          title: "Your email",
          placeholder: null,
          required: true,
        },
        {
          type: "FULL_NAME",
          title: "Your name",
          placeholder: "First and last",
          required: true,
        },
        {
          type: "HOST",
          title: "Who are you seeing?",
          placeholder: null,
          required: true,
        },
        {
          type: "CHOICE",
          title: "Inducted?",
          placeholder: null,
          required: false,
          options: ["Yes", "No"],
        },
      ],
      recipients: [
        { personId: sam.id, role: "FALLBACK" },
        { personId: alex.id, role: "FALLBACK" },
      ],
    },
    actor,
  );
  const delivery = await createButton(
    db,
    site.id,
    {
      ...base,
      type: "DELIVERY",
      internalName: "Delivery",
      label: "A delivery",
      description: "Drop-offs and pick-ups",
      iconPreset: null,
      fields: [
        {
          type: "FULL_NAME",
          title: "Your name",
          placeholder: null,
          required: true,
        },
        {
          type: "COURIER",
          title: "Who are you with?",
          placeholder: null,
          required: true,
        },
      ],
      couriers: [
        { name: "Example Freight", routing: "DISPATCH", isActive: true },
        { name: "Example Food", routing: "RECIPIENT", isActive: false },
      ],
      recipients: [{ personId: sam.id, role: "RECIPIENT" }],
      deliveryDirections: "Drive round to the back.",
    },
    actor,
  );
  await db.button.update({
    where: { id: delivery.id },
    data: { isActive: false },
  });
  return { site, checkIn, delivery };
}

describe("exportSiteSetup", () => {
  test("writes the whole setup, people by email and departments by name", async () => {
    const { site, checkIn, delivery } = await setUp();
    const setup = await exportSiteSetup(db, site.id);
    const ids = (b: typeof checkIn) => b.fields.map((f) => f.id);
    expect(setup).toEqual({
      format: 1,
      settings: {
        displayName: "Example North",
        timezone: "Australia/Brisbane",
        endOfDaySignOut: "23:59",
        signOutReminderAt: "17:00",
        welcomeText: "Welcome",
        buttonScreenText: "What brings you in?",
        layout: "TEXT_LOGO",
        startButtonLabel: "Sign in",
        themeMode: "DARK",
        collectionNotice: "We collect your name.\nAsk us why.",
        returningVisitorDays: 30,
        showSignOutButton: true,
        wakeEnabled: false,
        idleTimeoutSeconds: 60,
        receptionPhone: "07 0000 0000",
      },
      buttons: [
        {
          id: checkIn.id,
          isActive: true,
          type: "CHECK_IN",
          internalName: "Visitor",
          label: "Visiting someone",
          description: "Find the person you're seeing",
          iconPreset: "PERSON",
          hostScope: "PEOPLE",
          defaultVisitMinutes: 60,
          thanksHeader: "Thanks",
          thanksBody: "Please take a seat.",
          returningVisitors: true,
          deliveryDirections: null,
          fields: [
            {
              id: ids(checkIn)[0],
              type: "EMAIL",
              title: "Your email",
              placeholder: null,
              required: true,
            },
            {
              id: ids(checkIn)[1],
              type: "FULL_NAME",
              title: "Your name",
              placeholder: "First and last",
              required: true,
            },
            {
              id: ids(checkIn)[2],
              type: "HOST",
              title: "Who are you seeing?",
              placeholder: null,
              required: true,
            },
            {
              id: ids(checkIn)[3],
              type: "CHOICE",
              title: "Inducted?",
              placeholder: null,
              required: false,
              options: ["Yes", "No"],
            },
          ],
          couriers: [],
          recipients: [
            { email: "front.desk@example.org", role: "FALLBACK" },
            { email: "sam.example@example.org", role: "FALLBACK" },
          ],
        },
        {
          id: delivery.id,
          isActive: false,
          type: "DELIVERY",
          internalName: "Delivery",
          label: "A delivery",
          description: "Drop-offs and pick-ups",
          iconPreset: null,
          hostScope: null,
          defaultVisitMinutes: null,
          thanksHeader: "Thanks",
          thanksBody: "Please take a seat.",
          returningVisitors: false,
          deliveryDirections: "Drive round to the back.",
          fields: [
            {
              id: ids(delivery)[0],
              type: "FULL_NAME",
              title: "Your name",
              placeholder: null,
              required: true,
            },
            {
              id: ids(delivery)[1],
              type: "COURIER",
              title: "Who are you with?",
              placeholder: null,
              required: true,
            },
          ],
          couriers: [
            {
              id: delivery.couriers[0]?.id,
              name: "Example Freight",
              routing: "DISPATCH",
              isActive: true,
            },
            {
              id: delivery.couriers[1]?.id,
              name: "Example Food",
              routing: "RECIPIENT",
              isActive: false,
            },
          ],
          recipients: [{ email: "sam.example@example.org", role: "RECIPIENT" }],
        },
      ],
      departments: [
        { name: "Accounts", hidden: true, contacts: [] },
        {
          name: "Workshop",
          hidden: false,
          contacts: ["front.desk@example.org", "sam.example@example.org"],
        },
      ],
    });
  });

  test("gives a file the schema accepts as it is", async () => {
    const { site } = await setUp();
    const setup = await exportSiteSetup(db, site.id);
    expect(SiteSetup.parse(JSON.parse(JSON.stringify(setup)))).toEqual(setup);
  });

  test("gives the same file twice", async () => {
    const { site } = await setUp();
    expect(await exportSiteSetup(db, site.id)).toEqual(
      await exportSiteSetup(db, site.id),
    );
  });

  test("refuses a site that doesn't exist", async () => {
    await expect(exportSiteSetup(db, 999_999)).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
