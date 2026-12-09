import {
  type SaveButtonRequest,
  type SetupRecipient,
  SiteSetup,
} from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createButton } from "./buttons.js";
import type { Database } from "./db.js";
import { siteSetupCommand } from "./site-setup-command.js";
import { exportSiteSetup, importSiteSetup } from "./site-setup.js";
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

// Each site set up here has people of its own, at a domain of its own.
let sites = 0;
async function setUp() {
  sites += 1;
  const domain = `example${String(sites)}.org`;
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
      workdayEndsAt: "16:30",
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
      data: {
        hrtId: hrtId(),
        name: `${name} ${String(sites)}`,
        level: 0,
        isActive,
        syncedAt,
      },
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
        derivedEmail: `${firstName}.Example@${domain}`,
        emailOverride,
        syncedAt,
      },
    });
  const sam = await person("Sam");
  const alex = await person("Alex", `front.desk@${domain}`);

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
          isActive: true,
        },
        {
          type: "FULL_NAME",
          title: "Your name",
          placeholder: "First and last",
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
        {
          type: "CHOICE",
          title: "Inducted?",
          placeholder: null,
          required: false,
          isActive: true,
          options: ["Yes", "No"],
        },
      ],
      recipients: [
        { kind: "PERSON", personId: sam.id, role: "FALLBACK" },
        { kind: "PERSON", personId: alex.id, role: "FALLBACK" },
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
          isActive: true,
        },
        {
          type: "COURIER",
          title: "Who are you with?",
          placeholder: null,
          required: true,
          isActive: true,
        },
      ],
      couriers: [
        { name: "Example Freight", routing: "DISPATCH", isActive: true },
        { name: "Example Food", routing: "RECIPIENT", isActive: false },
      ],
      recipients: [{ kind: "PERSON", personId: sam.id, role: "RECIPIENT" }],
      deliveryDirections: "Drive round to the back.",
    },
    actor,
  );
  await db.button.update({
    where: { id: delivery.id },
    data: { isActive: false },
  });
  return { site, checkIn, delivery, domain, sam, alex, workshop, accounts };
}

describe("exportSiteSetup", () => {
  test("writes the whole setup, people by email and departments by name", async () => {
    const { site, checkIn, delivery, domain, accounts } = await setUp();
    const setup = await exportSiteSetup(db, site.id);
    const ids = (b: typeof checkIn) => b.fields.map((f) => f.id);
    expect(setup).toEqual({
      format: 1,
      settings: {
        displayName: "Example North",
        timezone: "Australia/Brisbane",
        endOfDaySignOut: "23:59",
        signOutReminderAt: "17:00",
        workdayEndsAt: "16:30",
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
              isActive: true,
            },
            {
              id: ids(checkIn)[1],
              type: "FULL_NAME",
              title: "Your name",
              placeholder: "First and last",
              required: true,
              isActive: true,
            },
            {
              id: ids(checkIn)[2],
              type: "HOST",
              title: "Who are you seeing?",
              placeholder: null,
              required: true,
              isActive: true,
            },
            {
              id: ids(checkIn)[3],
              type: "CHOICE",
              title: "Inducted?",
              placeholder: null,
              required: false,
              isActive: true,
              options: ["Yes", "No"],
            },
          ],
          couriers: [],
          recipients: [
            { kind: "PERSON", email: `front.desk@${domain}`, role: "FALLBACK" },
            {
              kind: "PERSON",
              email: `sam.example@${domain}`,
              role: "FALLBACK",
            },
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
              isActive: true,
            },
            {
              id: ids(delivery)[1],
              type: "COURIER",
              title: "Who are you with?",
              placeholder: null,
              required: true,
              isActive: true,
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
          recipients: [
            {
              kind: "PERSON",
              email: `sam.example@${domain}`,
              role: "RECIPIENT",
            },
          ],
        },
      ],
      departments: [{ name: accounts.name, hidden: true }],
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

// Everything an import that saves nothing must leave as it was.
const snapshot = async () => ({
  sites: await db.site.findMany({ orderBy: { id: "asc" } }),
  buttons: await db.button.findMany({ orderBy: { id: "asc" } }),
  fields: await db.buttonField.findMany({ orderBy: { id: "asc" } }),
  couriers: await db.deliveryCompany.findMany({ orderBy: { id: "asc" } }),
  recipients: await db.buttonRecipient.findMany({ orderBy: { id: "asc" } }),
  hidden: await db.siteHiddenDepartment.findMany({ orderBy: { id: "asc" } }),
  events: await db.auditEvent.count(),
});

const importing = (siteId: number, setup: unknown, apply = true) =>
  importSiteSetup(db, siteId, SiteSetup.parse(setup), actor, { apply });

const signOut: SiteSetup["buttons"][number] = {
  isActive: true,
  type: "SIGN_OUT",
  internalName: "Sign out",
  label: "Sign out",
  description: null,
  iconPreset: "SIGN_OUT",
  hostScope: null,
  defaultVisitMinutes: null,
  thanksHeader: "Goodbye",
  thanksBody: "Thanks for visiting.",
  returningVisitors: false,
  deliveryDirections: null,
  fields: [],
  couriers: [],
  recipients: [],
};

// The site's file, changed: a setting, the sign-in button relabelled, the
// delivery button gone, a sign-out button added, and the departments
// changed round.
async function changedFile() {
  const fixture = await setUp();
  const file = await exportSiteSetup(db, fixture.site.id);
  const [checkIn] = file.buttons;
  if (checkIn === undefined) throw new Error("No sign-in button");
  const changed: SiteSetup = {
    ...file,
    settings: { ...file.settings, welcomeText: "Hello" },
    buttons: [{ ...checkIn, label: "Seeing someone" }, signOut],
    departments: [{ name: fixture.workshop.name, hidden: true }],
  };
  return { ...fixture, file, changed };
}

// An item as if new: the same, without its id.
function withoutId<Item extends { id?: number }>(item: Item): Item {
  const copy = { ...item };
  delete copy.id;
  return copy;
}

describe("importSiteSetup", () => {
  test("an export imported back changes nothing and records nothing", async () => {
    const { site } = await setUp();
    const file = await exportSiteSetup(db, site.id);
    const before = await snapshot();
    expect(await importing(site.id, file)).toEqual({
      changes: [],
      saved: false,
    });
    expect(await snapshot()).toEqual(before);
  });

  test("replaces the site's setup with the file's, with one audit event", async () => {
    const { site, delivery, workshop, accounts, file, changed } =
      await changedFile();
    const events = await db.auditEvent.count();

    expect(await importing(site.id, changed)).toEqual({
      saved: true,
      changes: [
        "Setting welcomeText changed",
        'Button "A delivery" deleted',
        'Button "Seeing someone" changed',
        'Button "Sign out" added',
        `Department "${accounts.name}" shown`,
        `Department "${workshop.name}" hidden`,
      ],
    });

    const after = await exportSiteSetup(db, site.id);
    expect(after.settings.welcomeText).toBe("Hello");
    expect(after.buttons.map((b) => [b.label, b.type])).toEqual([
      ["Seeing someone", "CHECK_IN"],
      ["Sign out", "SIGN_OUT"],
    ]);
    // The sign-in button and its questions keep their ids.
    expect(after.buttons[0]?.id).toBe(file.buttons[0]?.id);
    expect(after.buttons[0]?.fields.map((f) => f.id)).toEqual(
      file.buttons[0]?.fields.map((f) => f.id),
    );
    expect(after.departments).toEqual([{ name: workshop.name, hidden: true }]);
    expect(await db.button.count({ where: { id: delivery.id } })).toBe(0);
    expect(
      await db.deliveryCompany.count({ where: { buttonId: delivery.id } }),
    ).toBe(0);

    expect(await db.auditEvent.count()).toBe(events + 1);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({
      actor,
      action: "site.imported",
      entity: "Site",
      entityId: String(site.id),
      summary: 'Setup imported for site "Example North"',
      details: { changes: 6, buttons: 2 },
    });
    // And imported again, nothing changes.
    expect((await importing(site.id, after)).changes).toEqual([]);
  });

  test("a dry run says what would change, and saves nothing", async () => {
    const { site, changed } = await changedFile();
    const before = await snapshot();
    const result = await importing(site.id, changed, false);
    expect(result.saved).toBe(false);
    expect(result.changes).toHaveLength(6);
    expect(await snapshot()).toEqual(before);
  });

  test("copies one site's setup to another, without its ids", async () => {
    const from = await setUp();
    const to = await setUp();
    const file = await exportSiteSetup(db, from.site.id);
    const withoutIds: SiteSetup = {
      ...file,
      buttons: file.buttons.map((button) => ({
        ...withoutId(button),
        fields: button.fields.map(withoutId),
        couriers: button.couriers.map(withoutId),
      })),
      departments: [],
    };
    expect((await importing(to.site.id, withoutIds)).saved).toBe(true);
    const copied = await exportSiteSetup(db, to.site.id);
    expect(copied.buttons.map((b) => b.label)).toEqual(
      file.buttons.map((b) => b.label),
    );
    expect(copied.buttons[0]?.recipients).toEqual(file.buttons[0]?.recipients);
    expect(copied.buttons.map((b) => b.id)).not.toContain(file.buttons[0]?.id);
  });

  test("keeps someone HRT has made inactive where they're already listed", async () => {
    const { site, sam } = await setUp();
    const file = await exportSiteSetup(db, site.id);
    await db.person.update({
      where: { id: sam.id },
      data: { isActive: false },
    });
    expect(await importing(site.id, file)).toEqual({
      changes: [],
      saved: false,
    });
  });
});

describe("importSiteSetup refuses, saving nothing", () => {
  type Change = (
    file: SiteSetup,
    fixture: Awaited<ReturnType<typeof setUp>>,
  ) => Promise<SiteSetup> | SiteSetup;
  const withButton0 = (
    file: SiteSetup,
    change: (b: SiteSetup["buttons"][number]) => SiteSetup["buttons"][number],
  ): SiteSetup => ({
    ...file,
    buttons: file.buttons.map((b, i) => (i === 0 ? change(b) : b)),
  });
  const withFallback = (file: SiteSetup, email: string) =>
    withButton0(file, (b) => ({
      ...b,
      recipients: [{ kind: "PERSON", email, role: "FALLBACK" }],
    }));

  test.each<[string, Change, string, string]>([
    [
      "someone no one has the email of",
      (file, { domain }) => withFallback(file, `nobody@${domain}`),
      "buttons[0].recipients[0].email",
      "person_not_found",
    ],
    [
      "an email two people have",
      async (file, { domain, workshop, sam }) => {
        for (const firstName of ["Twin", "Twin"]) {
          await db.person.create({
            data: {
              hrtId: hrtId(),
              firstName,
              lastName: "Example",
              legalFirstName: firstName,
              legalLastName: "Example",
              title: "Technician",
              departmentId: workshop.id,
              locationId: sam.locationId,
              isActive: true,
              derivedEmail: `twin@${domain}`,
              syncedAt,
            },
          });
        }
        return withFallback(file, `twin@${domain}`);
      },
      "buttons[0].recipients[0].email",
      "email_ambiguous",
    ],
    [
      "adding someone HRT has made inactive",
      async (file, { domain, workshop, sam }) => {
        await db.person.create({
          data: {
            hrtId: hrtId(),
            firstName: "Gone",
            lastName: "Example",
            legalFirstName: "Gone",
            legalLastName: "Example",
            title: "Technician",
            departmentId: workshop.id,
            locationId: sam.locationId,
            isActive: false,
            derivedEmail: `gone@${domain}`,
            syncedAt,
          },
        });
        return withFallback(file, `gone@${domain}`);
      },
      "buttons[0].recipients[0].email",
      "person_inactive",
    ],
    [
      "a department there's none of",
      (file) => ({
        ...file,
        departments: [{ name: "Nowhere", hidden: true }],
      }),
      "departments[0].name",
      "department_not_found",
    ],
    [
      "another site's button",
      async (file) => {
        const other = await setUp();
        return withButton0(file, (b) => ({ ...b, id: other.checkIn.id }));
      },
      "buttons[0].id",
      "not_this_sites",
    ],
    [
      "another button's question",
      async (file) => {
        const other = await setUp();
        return withButton0(file, (b) => ({
          ...b,
          fields: b.fields.map((f, i) =>
            i === 0 ? { ...f, id: other.checkIn.fields[0]?.id } : f,
          ),
        }));
      },
      "buttons[0].fields[0].id",
      "not_this_buttons",
    ],
  ])("%s", async (_, change, path, rule) => {
    const fixture = await setUp();
    const file = await change(
      await exportSiteSetup(db, fixture.site.id),
      fixture,
    );
    const before = await snapshot();
    const refused: unknown = await importing(fixture.site.id, file).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ code: "bad_request" });
    expect((refused as { details: unknown[] }).details[0]).toEqual({
      path,
      rule,
    });
    expect(await snapshot()).toEqual(before);
  });

  test("a site that doesn't exist", async () => {
    const { site } = await setUp();
    const file = await exportSiteSetup(db, site.id);
    await expect(importing(999_999, file)).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("a setup file's recipients of each kind (D85)", () => {
  // The file with its first button (a sign-in) telling these instead.
  const telling = (file: SiteSetup, recipients: SetupRecipient[]) => ({
    ...file,
    buttons: file.buttons.map((b, i) => (i === 0 ? { ...b, recipients } : b)),
  });

  test("names a department as HRT does and a job title as listed, and reads them back unchanged", async () => {
    const fixture = await setUp();
    const { site, workshop, sam } = fixture;
    await db.departmentManager.create({
      data: { departmentId: workshop.id, personId: sam.id, syncedAt },
    });
    const file = telling(await exportSiteSetup(db, site.id), [
      { kind: "JOB_TITLE", jobTitle: "technician", role: "FALLBACK" },
      {
        kind: "DEPARTMENT_MANAGERS",
        department: workshop.name.toUpperCase(),
        role: "FALLBACK",
      },
    ]);
    expect((await importing(site.id, file)).saved).toBe(true);

    const after = await exportSiteSetup(db, site.id);
    expect(after.buttons[0]?.recipients).toEqual([
      {
        kind: "DEPARTMENT_MANAGERS",
        department: workshop.name,
        role: "FALLBACK",
      },
      { kind: "JOB_TITLE", jobTitle: "technician", role: "FALLBACK" },
    ]);
    expect((await importing(site.id, after)).changes).toEqual([]);

    // HRT takes the manager away: the file still reads back as it is.
    await db.departmentManager.deleteMany({
      where: { departmentId: workshop.id },
    });
    expect((await importing(site.id, after)).changes).toEqual([]);
  });

  test.each<
    [
      string,
      (f: Awaited<ReturnType<typeof setUp>>) => SetupRecipient,
      string,
      string,
    ]
  >([
    [
      "a department there's none of",
      () => ({
        kind: "DEPARTMENT_MANAGERS",
        department: "Nowhere",
        role: "FALLBACK",
      }),
      "buttons[0].recipients[0].department",
      "department_not_found",
    ],
    [
      "a department with no manager in HRT",
      ({ workshop }) => ({
        kind: "DEPARTMENT_MANAGERS",
        department: workshop.name,
        role: "FALLBACK",
      }),
      "buttons[0].recipients[0].department",
      "department_has_no_manager",
    ],
    [
      "a job title no one at the site holds",
      () => ({
        kind: "JOB_TITLE",
        jobTitle: "Harbour Pilot",
        role: "FALLBACK",
      }),
      "buttons[0].recipients[0].jobTitle",
      "job_title_not_held",
    ],
  ])("refuses %s, saving nothing", async (_, recipient, path, rule) => {
    const fixture = await setUp();
    const file = telling(await exportSiteSetup(db, fixture.site.id), [
      recipient(fixture),
    ]);
    const before = await snapshot();
    const refused: unknown = await importing(fixture.site.id, file).catch(
      (error: unknown) => error,
    );
    expect((refused as { details: unknown[] }).details).toEqual([
      { path, rule },
    ]);
    expect(await snapshot()).toEqual(before);
  });
});

describe("the site-setup command", () => {
  const run = async (args: string[], stdin = "") => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await siteSetupCommand(
      args,
      { db, adminEmails: new Set([actor]) },
      {
        readStdin: () => Promise.resolve(stdin),
        out: (line) => out.push(line),
        err: (line) => err.push(line),
      },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  test("lists the sites, and the locations without one", async () => {
    const { site } = await setUp();
    const location = await db.location.create({
      data: {
        hrtId: hrtId(),
        name: "Example West",
        state: "WA",
        timezone: "Australia/Perth",
        isActive: true,
        syncedAt,
      },
    });
    const { code, out } = await run(["sites"]);
    expect(code).toBe(0);
    expect(out).toMatch(/^Sites:\n/);
    expect(out).toContain(`\n  ${String(site.id)}  Example North\n`);
    expect(out).toContain(
      `Locations without a site:\n  ${String(location.id)}  Example West`,
    );

    const added = await run(["add", String(location.id), "--as", actor]);
    expect(added.code).toBe(0);
    expect(added.out).toMatch(/^Added site \d+, "Example West"\.$/);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({ actor, action: "site.created" });
    const again = await run(["add", String(location.id), "--as", actor]);
    expect(again.code).toBe(1);
  });

  test("exports a site's setup as JSON", async () => {
    const { site } = await setUp();
    const { code, out } = await run(["export", String(site.id)]);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual(await exportSiteSetup(db, site.id));
  });

  test("imports a file as a dry run, then with --apply", async () => {
    const { site, changed } = await changedFile();
    const file = JSON.stringify(changed);
    const args = ["import", String(site.id), "--as", "Admin@Example.org"];

    const dry = await run(args, file);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('Button "Sign out" added');
    expect(dry.out).toContain("Dry run: nothing saved.");

    const applied = await run([...args, "--apply"], file);
    expect(applied.out).toContain("Saved, with one audit event.");
    // The file's sign-out button has no id, so each import makes a new
    // one; the site's own export, imported back, changes nothing.
    const exported = await run(["export", String(site.id)]);
    const again = await run([...args, "--apply"], exported.out);
    expect(again.out).toBe(
      "Nothing to change: the site's setup already matches the file.",
    );
  });

  test("publishes a site's setup to its kiosk", async () => {
    const { site } = await setUp();
    const args = ["publish", String(site.id), "--as", actor];
    const first = await run(args);
    expect(first).toMatchObject({
      code: 0,
      out: "Published to the kiosk, with one audit event.",
    });
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({ actor, action: "site.published" });
    expect((await run(args)).out).toBe(
      "Nothing to publish: the kiosk already shows this setup.",
    );
  });

  test("names every problem in a file it refuses", async () => {
    const { site, file } = await changedFile();
    const broken = {
      ...file,
      settings: { ...file.settings, displayName: "" },
      buttons: file.buttons.map((b) => ({ ...b, label: "" })),
    };
    const { code, err } = await run(
      ["import", String(site.id), "--as", actor, "--apply"],
      JSON.stringify(broken),
    );
    expect(code).toBe(1);
    expect(err).toContain("  settings.displayName: too_short");
    expect(err).toContain("  buttons[0].label: too_short");
    expect(err).toContain("  buttons[1].label: too_short");
  });

  test.each([
    [["export"], 2, "Give the site's id"],
    [["unpublish", "1"], 2, "Say sites, add, export, import or publish."],
    [["publish", "1", "--as", actor, "--apply"], 2, "publish takes"],
    [["sites", "1"], 2, "sites takes nothing more."],
    [["add", "x"], 2, "Give the location's id"],
    [["add", "1", "--as", actor, "--apply"], 2, "add takes"],
    [["import", "1"], 2, "Name the admin with --as."],
    [["import", "1", "--as", actor, "--force"], 2, "import takes"],
    [
      ["import", "1", "--as", "staff@example.org"],
      1,
      "isn't one of ADMIN_EMAILS",
    ],
    [["export", "999999"], 1, "There's no site with that id."],
  ])("refuses %j", async (args, expected, message) => {
    const { code, err } = await run(args);
    expect(code).toBe(expected);
    expect(err).toContain(message);
  });

  test("refuses a file that isn't JSON", async () => {
    const { site } = await setUp();
    const { code, err } = await run(
      ["import", String(site.id), "--as", actor],
      "not json",
    );
    expect(code).toBe(1);
    expect(err).toBe("The file on stdin isn't JSON.");
  });
});
