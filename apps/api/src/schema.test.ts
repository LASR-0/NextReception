import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Database } from "./db.js";
import {
  type TestDatabase,
  PRISMA_CLI_TIMEOUT_MS,
  emptyFolder,
  migratedDatabase,
  runPrisma,
} from "./test-support/database.js";

// The tables (brief 1's HRT tables, work package D3; brief 2's kiosk
// configuration; brief 3's devices and files), on a database built from the committed migrations. Every
// name and place here is invented.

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
let nextHrtId = 1000;
const hrtId = () => (nextHrtId += 1);

const addLocation = (hrt = hrtId()) =>
  db.location.create({
    data: {
      hrtId: hrt,
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });

const addDepartment = (parentId: number | null = null, hrt = hrtId()) =>
  db.department.create({
    data: {
      hrtId: hrt,
      name: "Workshop",
      parentId,
      level: parentId === null ? 0 : 1,
      isActive: true,
      syncedAt,
    },
  });

async function addPerson(
  overrides: {
    hrtId?: number;
    departmentId?: number;
    locationId?: number;
  } = {},
) {
  const departmentId = overrides.departmentId ?? (await addDepartment()).id;
  const locationId = overrides.locationId ?? (await addLocation()).id;
  return db.person.create({
    data: {
      hrtId: overrides.hrtId ?? hrtId(),
      firstName: "Sam",
      lastName: "Example",
      legalFirstName: "Samantha",
      legalLastName: "Example",
      title: "Technician",
      departmentId,
      locationId,
      isActive: true,
      derivedEmail: "sam.example@example.org",
      syncedAt,
    },
  });
}

// A site with every field set, as D55's defaults would give it.
const addSite = (locationId: number) =>
  db.site.create({
    data: {
      locationId,
      displayName: "Example North",
      timezone: "Australia/Brisbane",
      endOfDaySignOut: "23:59",
      welcomeText: "",
      buttonScreenText: "",
      layout: "LOGO_TEXT",
      startButtonLabel: "",
      themeMode: "LIGHT",
      collectionNotice: "",
      returningVisitorDays: 90,
      showSignOutButton: true,
      wakeEnabled: true,
      idleTimeoutSeconds: 30,
    },
  });

// A CHECK_IN button at a new site, with every field set.
async function addButton(siteId?: number) {
  const site = siteId ?? (await addSite((await addLocation()).id)).id;
  return db.button.create({
    data: {
      siteId: site,
      type: "CHECK_IN",
      internalName: "Visitor",
      label: "Visiting someone",
      iconPreset: "PERSON",
      position: 0,
      isActive: true,
      hostScope: "BOTH",
      thanksHeader: "Thanks",
      thanksBody: "Someone will be with you soon.",
      returningVisitors: false,
    },
  });
}

describe("the migrations", () => {
  test("build the tables on an empty file", async () => {
    const tables = await db.$queryRaw<{ name: string }[]>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'
        AND name NOT LIKE 'sqlite%'
      ORDER BY name`;
    expect(tables.map((t) => t.name)).toEqual([
      "AuditEvent",
      "Button",
      "ButtonField",
      "ButtonRecipient",
      "DeliveryCompany",
      "Department",
      "DepartmentContact",
      "DepartmentManager",
      "Device",
      "Location",
      "Person",
      "PublishedSiteSetup",
      "Setting",
      "Site",
      "SiteHiddenDepartment",
      "StoredFile",
    ]);
  });

  test(
    "apply once: a second run has nothing to do",
    () => {
      const file = join(emptyFolder(), "twice.db");
      expect(runPrisma(["migrate", "deploy"], file)).toContain(
        "All migrations have been successfully applied",
      );
      expect(runPrisma(["migrate", "deploy"], file)).toContain(
        "No pending migrations to apply",
      );
    },
    PRISMA_CLI_TIMEOUT_MS,
  );
});

describe("HRT ids", () => {
  test.each([
    ["Location", () => addLocation(7)],
    ["Department", () => addDepartment(null, 7)],
    ["Person", () => addPerson({ hrtId: 7 })],
  ])("are unique in %s", async (_table, add) => {
    await add();
    await expect(add()).rejects.toMatchObject({ code: "P2002" });
  });
});

describe("relations", () => {
  test("refuse a person in a department that doesn't exist", async () => {
    const location = await addLocation();
    await expect(
      addPerson({ departmentId: 999_999, locationId: location.id }),
    ).rejects.toMatchObject({ code: "P2003" });
  });

  test("refuse a person at a location that doesn't exist", async () => {
    const department = await addDepartment();
    await expect(
      addPerson({ departmentId: department.id, locationId: 999_999 }),
    ).rejects.toMatchObject({ code: "P2003" });
  });

  test("nest departments", async () => {
    const parent = await addDepartment();
    const child = await addDepartment(parent.id);
    const found = await db.department.findUniqueOrThrow({
      where: { id: parent.id },
      include: { children: true },
    });
    expect(found.children.map((c) => c.id)).toEqual([child.id]);
  });

  test("list a department's managers once each", async () => {
    const department = await addDepartment();
    const manager = await addPerson();
    const link = {
      departmentId: department.id,
      personId: manager.id,
      syncedAt,
    };
    await db.departmentManager.create({ data: link });
    await expect(
      db.departmentManager.create({ data: link }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  test("give a person one backup, and leave the local fields empty", async () => {
    const backup = await addPerson();
    const person = await addPerson();
    expect(person).toMatchObject({ emailOverride: null, backupPersonId: null });
    await db.person.update({
      where: { id: person.id },
      data: {
        backupPersonId: backup.id,
        emailOverride: "s.example@example.org",
      },
    });
    const found = await db.person.findUniqueOrThrow({
      where: { id: backup.id },
      include: { backupFor: true },
    });
    expect(found.backupFor.map((p) => p.id)).toEqual([person.id]);
  });
});

describe("nothing copied from HRT can be deleted out from under", () => {
  test("a department with people in it", async () => {
    const person = await addPerson();
    await expect(
      db.department.delete({ where: { id: person.departmentId } }),
    ).rejects.toThrow();
  });

  test("a location with people at it", async () => {
    const person = await addPerson();
    await expect(
      db.location.delete({ where: { id: person.locationId } }),
    ).rejects.toThrow();
  });

  test("a department with sub-departments", async () => {
    const parent = await addDepartment();
    await addDepartment(parent.id);
    await expect(
      db.department.delete({ where: { id: parent.id } }),
    ).rejects.toThrow();
  });

  test("someone who is another person's backup", async () => {
    const backup = await addPerson();
    const person = await addPerson();
    await db.person.update({
      where: { id: person.id },
      data: { backupPersonId: backup.id },
    });
    await expect(
      db.person.delete({ where: { id: backup.id } }),
    ).rejects.toThrow();
  });
});

describe("sites", () => {
  test("leave the optional fields empty", async () => {
    const site = await addSite((await addLocation()).id);
    expect(site).toMatchObject({
      signOutReminderAt: null,
      receptionPhone: null,
    });
  });

  test("are one per location", async () => {
    const location = await addLocation();
    await addSite(location.id);
    await expect(addSite(location.id)).rejects.toMatchObject({
      code: "P2002",
    });
  });

  test("refuse a location that doesn't exist", async () => {
    await expect(addSite(999_999)).rejects.toMatchObject({ code: "P2003" });
  });

  test("keep their location from being deleted", async () => {
    const location = await addLocation();
    await addSite(location.id);
    await expect(
      db.location.delete({ where: { id: location.id } }),
    ).rejects.toThrow();
  });

  test("refuse a layout or theme the schema doesn't list", async () => {
    const site = await addSite((await addLocation()).id);
    await expect(
      db.site.update({
        where: { id: site.id },
        // @ts-expect-error: not a HomeLayout, which the client refuses
        data: { layout: "CENTRED" },
      }),
    ).rejects.toThrow();
    await expect(
      db.site.update({
        where: { id: site.id },
        // @ts-expect-error: not a ThemeMode
        data: { themeMode: "SEPIA" },
      }),
    ).rejects.toThrow();
  });
});

describe("buttons", () => {
  test("leave the optional fields empty", async () => {
    const button = await addButton();
    const found = await db.button.findUniqueOrThrow({
      where: { id: button.id },
    });
    expect(found).toMatchObject({
      description: null,
      defaultVisitMinutes: null,
      deliveryDirections: null,
    });
  });

  test("refuse a site that doesn't exist", async () => {
    await expect(addButton(999_999)).rejects.toMatchObject({ code: "P2003" });
  });

  test("keep their site from being deleted", async () => {
    const button = await addButton();
    await expect(
      db.site.delete({ where: { id: button.siteId } }),
    ).rejects.toThrow();
  });

  test("refuse a type or host scope the schema doesn't list", async () => {
    const button = await addButton();
    await expect(
      db.button.update({
        where: { id: button.id },
        // @ts-expect-error: not a ButtonType, which the client refuses
        data: { type: "COLLECTION" },
      }),
    ).rejects.toThrow();
    await expect(
      db.button.update({
        where: { id: button.id },
        // @ts-expect-error: not a HostScope
        data: { hostScope: "EVERYONE" },
      }),
    ).rejects.toThrow();
  });
});

describe("button fields", () => {
  const addField = (buttonId: number, position = 0) =>
    db.buttonField.create({
      data: {
        buttonId,
        fieldType: "CHOICE",
        position,
        title: "Have you been inducted?",
        required: true,
        options: ["Yes", "No"],
      },
    });

  test("keep their options in order, listed by position", async () => {
    const button = await addButton();
    await addField(button.id, 1);
    await addField(button.id, 0);
    const found = await db.button.findUniqueOrThrow({
      where: { id: button.id },
      include: { fields: { orderBy: { position: "asc" } } },
    });
    expect(found.fields.map((f) => f.position)).toEqual([0, 1]);
    expect(found.fields[0]).toMatchObject({
      options: ["Yes", "No"],
      placeholder: null,
    });
  });

  test("refuse a button that doesn't exist", async () => {
    await expect(addField(999_999)).rejects.toMatchObject({ code: "P2003" });
  });

  test("keep their button from being deleted", async () => {
    const button = await addButton();
    await addField(button.id);
    await expect(
      db.button.delete({ where: { id: button.id } }),
    ).rejects.toThrow();
  });

  test("refuse a field type the schema doesn't list", async () => {
    const button = await addButton();
    await expect(
      db.buttonField.create({
        data: {
          buttonId: button.id,
          // @ts-expect-error: not a FieldType
          fieldType: "SIGNATURE",
          position: 0,
          title: "Sign here",
          required: true,
        },
      }),
    ).rejects.toThrow();
  });
});

describe("button recipients", () => {
  test("list a person once per role, and allow both roles", async () => {
    const button = await addButton();
    const person = await addPerson();
    const recipient = {
      buttonId: button.id,
      personId: person.id,
      role: "RECIPIENT",
    } as const;
    await db.buttonRecipient.create({ data: recipient });
    await expect(
      db.buttonRecipient.create({ data: recipient }),
    ).rejects.toMatchObject({ code: "P2002" });
    await db.buttonRecipient.create({
      data: { ...recipient, role: "FALLBACK" },
    });
    const found = await db.button.findUniqueOrThrow({
      where: { id: button.id },
      include: { recipients: true },
    });
    expect(found.recipients.map((r) => r.role).sort()).toEqual([
      "FALLBACK",
      "RECIPIENT",
    ]);
  });

  test("refuse a person or button that doesn't exist", async () => {
    const button = await addButton();
    const person = await addPerson();
    await expect(
      db.buttonRecipient.create({
        data: { buttonId: button.id, personId: 999_999, role: "RECIPIENT" },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    await expect(
      db.buttonRecipient.create({
        data: { buttonId: 999_999, personId: person.id, role: "RECIPIENT" },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
  });

  test("keep their button and person from being deleted", async () => {
    const button = await addButton();
    const person = await addPerson();
    await db.buttonRecipient.create({
      data: { buttonId: button.id, personId: person.id, role: "FALLBACK" },
    });
    await expect(
      db.button.delete({ where: { id: button.id } }),
    ).rejects.toThrow();
    await expect(
      db.person.delete({ where: { id: person.id } }),
    ).rejects.toThrow();
  });

  test("refuse a role the schema doesn't list", async () => {
    const button = await addButton();
    const person = await addPerson();
    await expect(
      db.buttonRecipient.create({
        // @ts-expect-error: not a RecipientRole
        data: { buttonId: button.id, personId: person.id, role: "CC" },
      }),
    ).rejects.toThrow();
  });
});

describe("couriers", () => {
  const addCourier = (buttonId: number, position = 0) =>
    db.deliveryCompany.create({
      data: {
        buttonId,
        name: "Example Freight",
        routing: "DISPATCH",
        position,
        isActive: true,
      },
    });

  test("are listed on their button by position", async () => {
    const button = await addButton();
    await addCourier(button.id, 1);
    await addCourier(button.id, 0);
    const found = await db.button.findUniqueOrThrow({
      where: { id: button.id },
      include: { couriers: { orderBy: { position: "asc" } } },
    });
    expect(found.couriers.map((c) => c.position)).toEqual([0, 1]);
  });

  test("refuse a button that doesn't exist", async () => {
    await expect(addCourier(999_999)).rejects.toMatchObject({
      code: "P2003",
    });
  });

  test("keep their button from being deleted", async () => {
    const button = await addButton();
    await addCourier(button.id);
    await expect(
      db.button.delete({ where: { id: button.id } }),
    ).rejects.toThrow();
  });

  test("refuse a routing the schema doesn't list", async () => {
    const button = await addButton();
    await expect(
      db.deliveryCompany.create({
        data: {
          buttonId: button.id,
          name: "Example Freight",
          // @ts-expect-error: not a CourierRouting
          routing: "RECEPTION",
          position: 0,
          isActive: true,
        },
      }),
    ).rejects.toThrow();
  });
});

describe("department contacts", () => {
  async function addContact(siteId?: number) {
    const site = siteId ?? (await addSite((await addLocation()).id)).id;
    const department = await addDepartment();
    const person = await addPerson();
    const contact = {
      siteId: site,
      departmentId: department.id,
      personId: person.id,
    };
    await db.departmentContact.create({ data: contact });
    return contact;
  }

  test("list a person once per department at a site", async () => {
    const contact = await addContact();
    await expect(
      db.departmentContact.create({ data: contact }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  test("differ by site", async () => {
    const contact = await addContact();
    const other = await addSite((await addLocation()).id);
    await db.departmentContact.create({
      data: { ...contact, siteId: other.id },
    });
    const atFirst = await db.departmentContact.findMany({
      where: { siteId: contact.siteId },
    });
    expect(atFirst).toHaveLength(1);
  });

  test("refuse a site, department or person that doesn't exist", async () => {
    const contact = await addContact();
    for (const missing of [
      { siteId: 999_999 },
      { departmentId: 999_999 },
      { personId: 999_999 },
    ]) {
      await expect(
        db.departmentContact.create({ data: { ...contact, ...missing } }),
      ).rejects.toMatchObject({ code: "P2003" });
    }
  });

  test("keep their site, department and person from being deleted", async () => {
    const contact = await addContact();
    await expect(
      db.site.delete({ where: { id: contact.siteId } }),
    ).rejects.toThrow();
    await expect(
      db.department.delete({ where: { id: contact.departmentId } }),
    ).rejects.toThrow();
    await expect(
      db.person.delete({ where: { id: contact.personId } }),
    ).rejects.toThrow();
  });
});

describe("hidden departments", () => {
  test("are hidden once per site, and only at that site", async () => {
    const site = await addSite((await addLocation()).id);
    const other = await addSite((await addLocation()).id);
    const department = await addDepartment();
    const hidden = { siteId: site.id, departmentId: department.id };
    await db.siteHiddenDepartment.create({ data: hidden });
    await expect(
      db.siteHiddenDepartment.create({ data: hidden }),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(
      await db.siteHiddenDepartment.count({ where: { siteId: other.id } }),
    ).toBe(0);
  });

  test("refuse a site or department that doesn't exist", async () => {
    const site = await addSite((await addLocation()).id);
    const department = await addDepartment();
    await expect(
      db.siteHiddenDepartment.create({
        data: { siteId: 999_999, departmentId: department.id },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    await expect(
      db.siteHiddenDepartment.create({
        data: { siteId: site.id, departmentId: 999_999 },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
  });

  test("keep their site and department from being deleted", async () => {
    const site = await addSite((await addLocation()).id);
    const department = await addDepartment();
    await db.siteHiddenDepartment.create({
      data: { siteId: site.id, departmentId: department.id },
    });
    await expect(db.site.delete({ where: { id: site.id } })).rejects.toThrow();
    await expect(
      db.department.delete({ where: { id: department.id } }),
    ).rejects.toThrow();
  });
});

describe("published setups", () => {
  // A stand-in for the setup file (F2): any JSON is stored as it is.
  const setup = {
    settings: { displayName: "Example North", idleTimeoutSeconds: 30 },
    buttons: [{ type: "SIGN_OUT", label: "Signing out", fields: [] }],
    hiddenDepartments: [],
  };
  const publishedAt = new Date("2026-12-07T01:00:00Z");

  const publish = (siteId: number) =>
    db.publishedSiteSetup.create({
      data: { siteId, setup, publishedAt, publishedBy: "admin@example.org" },
    });

  test("keep the setup as it was stored, with when and by whom", async () => {
    const site = await addSite((await addLocation()).id);
    await publish(site.id);
    const published = await db.publishedSiteSetup.findUniqueOrThrow({
      where: { siteId: site.id },
    });
    expect(published).toMatchObject({
      setup,
      publishedAt,
      publishedBy: "admin@example.org",
    });
  });

  test("are one per site: publishing again replaces it", async () => {
    const site = await addSite((await addLocation()).id);
    await publish(site.id);
    await expect(publish(site.id)).rejects.toMatchObject({ code: "P2002" });
    const later = new Date("2026-12-08T01:00:00Z");
    await db.publishedSiteSetup.update({
      where: { siteId: site.id },
      data: { setup: { ...setup, buttons: [] }, publishedAt: later },
    });
    const rows = await db.publishedSiteSetup.findMany({
      where: { siteId: site.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      setup: { buttons: [] },
      publishedAt: later,
    });
  });

  test("refuse a site that doesn't exist", async () => {
    await expect(publish(999_999)).rejects.toMatchObject({ code: "P2003" });
  });

  test("keep their site from being deleted", async () => {
    const site = await addSite((await addLocation()).id);
    await publish(site.id);
    await expect(db.site.delete({ where: { id: site.id } })).rejects.toThrow();
  });
});

describe("devices", () => {
  const addDevice = async (
    data: { tokenHash?: string; pairingCodeHash?: string } = {},
    siteId?: number,
  ) =>
    db.device.create({
      data: {
        siteId: siteId ?? (await addSite((await addLocation()).id)).id,
        name: "Front desk",
        ...data,
      },
    });

  test("start unpaired, with nothing reported", async () => {
    const device = await addDevice();
    expect(device).toMatchObject({
      tokenHash: null,
      pairingCodeHash: null,
      pairingExpiresAt: null,
      pairedAt: null,
      revokedAt: null,
      lastSeenAt: null,
      appVersion: null,
      batteryLevel: null,
      isCharging: null,
      offlineAlertSentAt: null,
    });
    expect(device.createdAt).toBeInstanceOf(Date);
  });

  test("keep each token and pairing code to one device", async () => {
    const first = await addDevice({
      tokenHash: "token-a",
      pairingCodeHash: "code-a",
    });
    await expect(
      addDevice({ tokenHash: "token-a" }, first.siteId),
    ).rejects.toMatchObject({ code: "P2002" });
    await expect(
      addDevice({ pairingCodeHash: "code-a" }, first.siteId),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  test("allow many devices with no token or code", async () => {
    const first = await addDevice();
    await addDevice({}, first.siteId);
    expect(await db.device.count({ where: { siteId: first.siteId } })).toBe(2);
  });

  test("refuse a site that doesn't exist", async () => {
    await expect(addDevice({}, 999_999)).rejects.toMatchObject({
      code: "P2003",
    });
  });

  test("keep their site from being deleted", async () => {
    const device = await addDevice();
    await expect(
      db.site.delete({ where: { id: device.siteId } }),
    ).rejects.toThrow();
  });
});

describe("stored files", () => {
  const addFile = (path: string, deleteAfter: Date | null = null) =>
    db.storedFile.create({
      data: {
        kind: "VISITOR_PHOTO",
        path,
        mimeType: "image/jpeg",
        bytes: 41_000,
        deleteAfter,
      },
    });

  test("keep what was stored, with when", async () => {
    const deleteAfter = new Date("2027-06-08T00:00:00Z");
    const file = await addFile("3f2a9c.jpg", deleteAfter);
    expect(file).toMatchObject({
      kind: "VISITOR_PHOTO",
      path: "3f2a9c.jpg",
      mimeType: "image/jpeg",
      bytes: 41_000,
      deleteAfter,
    });
    expect(file.createdAt).toBeInstanceOf(Date);
  });

  test("give each file its own path", async () => {
    await addFile("b71e04.jpg");
    await expect(addFile("b71e04.jpg")).rejects.toMatchObject({
      code: "P2002",
    });
  });

  test("refuse a kind the schema doesn't list", async () => {
    await expect(
      db.storedFile.create({
        data: {
          // @ts-expect-error: not a StoredFileKind until uploads (D44)
          kind: "LOGO",
          path: "c0ffee.jpg",
          mimeType: "image/jpeg",
          bytes: 1,
        },
      }),
    ).rejects.toThrow();
  });
});
