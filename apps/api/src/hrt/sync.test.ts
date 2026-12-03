import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { readSetting, seedSettings } from "../settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import {
  STAND_IN_KEY,
  type StandInHrt,
  standInData,
  startStandInHrt,
} from "../test-support/stand-in-hrt.js";
import { createHrtClient } from "./client.js";
import { runHrtSync } from "./sync.js";

// The sync against the stand-in HRT (invented data: two locations plus
// HRT's -1, two departments, three employees, one linked manager) and a
// fresh database per test. These follow the brief's acceptance criteria for
// the database and sync.

let hrt: StandInHrt;
beforeAll(async () => {
  hrt = await startStandInHrt();
});
afterAll(async () => {
  await hrt.close();
});

let testDb: TestDatabase;
let db: Database;
const logLines: Record<string, unknown>[] = [];
const logger = createLogger({
  level: "debug",
  write: (line) => logLines.push(JSON.parse(line) as Record<string, unknown>),
});

beforeEach(async () => {
  hrt.reset();
  logLines.length = 0;
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
});
afterEach(async () => {
  await testDb.close();
});

const NOW = new Date("2026-12-01T00:00:00.000Z");
const sync = (beforeCommit?: () => void) =>
  runHrtSync({
    db,
    client: createHrtClient({ baseUrl: hrt.url, apiKey: STAND_IN_KEY }),
    logger,
    now: () => NOW,
    beforeCommit,
  });

const employees = () => standInData()["/api/employees?activeOnly=true"];
// The stand-in's three employees, by name.
function three() {
  const [alex, sam, jo] = employees();
  if (!alex || !sam || !jo) throw new Error("the stand-in has three employees");
  return { alex, sam, jo };
}
const withEmployees = (list: ReturnType<typeof employees>) => {
  hrt.answer("/api/employees?activeOnly=true", { body: list });
};

// Everything the sync wrote, minus bookkeeping, to compare runs.
async function contents() {
  const [locations, departments, people, managers] = await Promise.all([
    db.location.findMany({
      orderBy: { hrtId: "asc" },
      omit: { syncedAt: true },
    }),
    db.department.findMany({
      orderBy: { hrtId: "asc" },
      omit: { syncedAt: true },
    }),
    db.person.findMany({ orderBy: { hrtId: "asc" }, omit: { syncedAt: true } }),
    db.departmentManager.findMany({
      orderBy: { id: "asc" },
      omit: { syncedAt: true },
    }),
  ]);
  return { locations, departments, people, managers };
}

const person = (hrtId: number) =>
  db.person.findUniqueOrThrow({ where: { hrtId } });
const events = () => db.auditEvent.findMany({ orderBy: { id: "asc" } });

describe("a first sync", () => {
  test("loads the locations with their time zones, skipping HRT's -1", async () => {
    expect((await sync()).ok).toBe(true);
    const locations = await db.location.findMany({ orderBy: { hrtId: "asc" } });
    expect(
      locations.map((l) => [l.hrtId, l.name, l.state, l.timezone]),
    ).toEqual([
      [1, "Example North", "QLD", "Australia/Brisbane"],
      [2, "Example West", "WA", "Australia/Perth"],
    ]);
  });

  test("loads the departments with their parents and levels", async () => {
    await sync();
    const operations = await db.department.findUniqueOrThrow({
      where: { hrtId: 10 },
    });
    const workshop = await db.department.findUniqueOrThrow({
      where: { hrtId: 11 },
    });
    expect(operations).toMatchObject({
      parentId: null,
      level: 0,
      isActive: true,
    });
    expect(workshop).toMatchObject({ parentId: operations.id, level: 1 });
  });

  test("loads every active person, with names and emails by HRT's rule", async () => {
    await sync();
    const people = await db.person.findMany({ orderBy: { hrtId: "asc" } });
    expect(
      people.map((p) => [
        p.hrtId,
        p.firstName,
        p.lastName,
        p.legalFirstName,
        p.derivedEmail,
      ]),
    ).toEqual([
      // Preferred first name used; legal kept for reference.
      [101, "Alex", "Example", "Alexandra", "alex.example@example.org"],
      [102, "Samuel", "Sample", "Samuel", "samuel.sample@example.org"],
      // Spaces removed from the email, as HRT does.
      [103, "Jo", "Van der Berg", "Jo", "jo.vanderberg@example.org"],
    ]);
    expect(people.every((p) => p.isActive && p.mobile === "0400 000 000")).toBe(
      true,
    );
  });

  test("links managers through their employee record", async () => {
    await sync();
    const managers = await db.departmentManager.findMany({
      include: { department: true, person: true },
    });
    expect(managers.map((m) => [m.department.hrtId, m.person.hrtId])).toEqual([
      [10, 101],
    ]);
  });

  test("records the counts in an audit event, and the success time", async () => {
    const outcome = await sync();
    expect(outcome).toMatchObject({
      ok: true,
      summary: {
        locations: { added: 2, updated: 0, deactivated: 0 },
        departments: { added: 2, updated: 0, deactivated: 0 },
        people: { added: 3, updated: 0, deactivated: 0 },
        managersAdded: 1,
        managersRemoved: 0,
        peopleSkipped: 0,
        managersUnlinked: 0,
      },
    });
    const [event] = await events();
    expect(event).toMatchObject({
      actor: "system",
      action: "hrt.sync.succeeded",
      summary:
        "Synced from HRT: people 3 added, 0 updated, 0 made inactive; departments 2 added, 0 updated, 0 made inactive; locations 2 added, 0 updated, 0 made inactive. Derived emails match HRT logins for 1 of 1 people.",
      details: expect.objectContaining({
        peopleAdded: 3,
        managersAdded: 1,
      }) as unknown,
    });
    expect(await readSetting(db, "HRT_LAST_SYNC_SUCCEEDED_AT")).toBe(
      NOW.toISOString(),
    );
  });
});

describe("derived emails against HRT logins (D11)", () => {
  test("counts people with a login, and those whose derived email differs", async () => {
    const [alexUser, robin] = standInData()["/api/users"];
    hrt.answer("/api/users", {
      body: [
        // Alex's login is the legal name, not the preferred one.
        { ...alexUser, email: "Alexandra.Example@example.org" },
        // Robin's login now links to Samuel, and matches.
        { ...robin, employeeId: 102, email: "SAMUEL.SAMPLE@example.org " },
        // A login for someone who isn't synced isn't compared.
        { ...robin, id: "user-3", employeeId: 999, email: "x@example.org" },
      ],
    });
    const outcome = await sync();
    expect(outcome).toMatchObject({
      summary: { emailsCompared: 2, emailsDiffering: 1 },
    });
    expect((await events())[0]?.summary).toContain(
      "Derived emails match HRT logins for 1 of 2 people.",
    );
  });

  test("leaves the sentence out when nobody has a login", async () => {
    hrt.answer("/api/users", { body: [] });
    await sync();
    expect((await events())[0]?.summary).not.toContain("Derived emails");
  });

  test("never logs or records a login's address", async () => {
    const [alexUser] = standInData()["/api/users"];
    hrt.answer("/api/users", {
      body: [{ ...alexUser, email: "login-only.address@example.org" }],
    });
    await sync();
    const everything = JSON.stringify([logLines, await events()]);
    expect(everything).not.toContain("login-only");
  });
});

describe("a second sync in a row", () => {
  test("adds nothing and changes nothing", async () => {
    await sync();
    const before = await contents();
    const outcome = await sync();
    expect(outcome).toMatchObject({
      ok: true,
      summary: {
        locations: { added: 0, updated: 0, deactivated: 0 },
        departments: { added: 0, updated: 0, deactivated: 0 },
        people: { added: 0, updated: 0, deactivated: 0 },
        managersAdded: 0,
        managersRemoved: 0,
      },
    });
    expect(await contents()).toEqual(before);
  });
});

describe("changes in HRT", () => {
  test("someone no longer active is made inactive, not deleted", async () => {
    await sync();
    withEmployees(employees().filter((e) => e.id !== 102));
    const outcome = await sync();
    expect(outcome).toMatchObject({ summary: { people: { deactivated: 1 } } });
    expect(await person(102)).toMatchObject({ isActive: false });
    expect(await db.person.count()).toBe(3);
  });

  test("someone who comes back is made active again", async () => {
    await sync();
    withEmployees(employees().filter((e) => e.id !== 102));
    await sync();
    hrt.reset();
    const outcome = await sync();
    expect(outcome).toMatchObject({ summary: { people: { updated: 1 } } });
    expect(await person(102)).toMatchObject({ isActive: true });
  });

  test("someone past their finish date is inactive, before it they aren't", async () => {
    const { alex, sam, jo } = three();
    withEmployees([
      { ...alex, finishDate: "2026-11-30T00:00:00.000Z" },
      { ...sam, finishDate: "2026-12-31T00:00:00.000Z" },
      jo,
    ]);
    await sync();
    expect(await person(101)).toMatchObject({ isActive: false });
    expect(await person(102)).toMatchObject({ isActive: true });
  });

  test("a change of name updates the person and their derived email", async () => {
    await sync();
    const { alex, sam, jo } = three();
    withEmployees([{ ...alex, preferredFirstName: "Lex" }, sam, jo]);
    const outcome = await sync();
    expect(outcome).toMatchObject({ summary: { people: { updated: 1 } } });
    expect(await person(101)).toMatchObject({
      firstName: "Lex",
      derivedEmail: "lex.example@example.org",
    });
  });

  test("a manager HRT no longer lists is removed", async () => {
    await sync();
    const users = standInData()["/api/users"].map((u) => ({
      ...u,
      managedDepartments: [],
    }));
    hrt.answer("/api/users", { body: users });
    const outcome = await sync();
    expect(outcome).toMatchObject({ summary: { managersRemoved: 1 } });
    expect(await db.departmentManager.count()).toBe(0);
  });

  test("a department or location HRT stops listing is made inactive", async () => {
    await sync();
    const departments = standInData()["/api/departments"];
    const locations = standInData()["/api/locations"];
    hrt.answer("/api/departments", { body: [departments[0]] });
    hrt.answer("/api/locations", { body: locations.filter((l) => l.id !== 2) });
    withEmployees(
      employees().filter((e) => e.departmentId !== 11 && e.locationId !== 2),
    );
    const outcome = await sync();
    expect(outcome).toMatchObject({
      summary: {
        departments: { deactivated: 1 },
        locations: { deactivated: 1 },
      },
    });
    expect(
      await db.department.findUniqueOrThrow({ where: { hrtId: 11 } }),
    ).toMatchObject({
      isActive: false,
    });
  });
});

describe("what the sync never touches", () => {
  test("an email override and a backup survive a re-sync", async () => {
    await sync();
    const backup = await person(102);
    await db.person.update({
      where: { hrtId: 101 },
      data: {
        emailOverride: "a.example@example.org",
        backupPersonId: backup.id,
      },
    });
    const { alex, sam, jo } = three();
    withEmployees([{ ...alex, title: "Senior technician" }, sam, jo]);
    await sync();
    expect(await person(101)).toMatchObject({
      title: "Senior technician",
      emailOverride: "a.example@example.org",
      backupPersonId: backup.id,
    });
  });
});

describe("data the sync can't place", () => {
  test("a person in a department HRT doesn't list is skipped and counted", async () => {
    const { alex, sam, jo } = three();
    withEmployees([alex, sam, jo, { ...alex, id: 104, departmentId: -1 }]);
    const outcome = await sync();
    expect(outcome).toMatchObject({ ok: true, summary: { peopleSkipped: 1 } });
    expect(await db.person.count()).toBe(3);
  });

  test("a manager with no employee record is counted, not guessed", async () => {
    const users = standInData()["/api/users"];
    hrt.answer("/api/users", {
      body: [users[0], { ...users[1], managedDepartments: [{ id: 11 }] }],
    });
    const outcome = await sync();
    expect(outcome).toMatchObject({
      summary: { managersUnlinked: 1, managersAdded: 1 },
    });
  });
});

// HRT's locations with some states changed, by location id.
function locationsWithStates(states: Record<number, string>) {
  return standInData()["/api/locations"].map((location) => ({
    ...location,
    state: states[location.id] ?? location.state,
  }));
}
// The stand-in's one person at location 2.
function personAtLocation2() {
  const found = employees().find((e) => e.locationId === 2);
  if (!found) throw new Error("the stand-in has someone at location 2");
  return found;
}

// Decision D40: a location whose state the map doesn't list is left out,
// with its people, and the run says so.
describe("locations in states the map doesn't list", () => {
  test("are left out, with their people, and the log, event and summary say so", async () => {
    hrt.answer("/api/locations", { body: locationsWithStates({ 2: "Otago" }) });

    const outcome = await sync();

    expect(outcome).toMatchObject({
      ok: true,
      summary: {
        locationsSkipped: 1,
        statesSkipped: ["Otago"],
        peopleSkipped: 1,
      },
    });
    expect((await db.location.findMany()).map((l) => l.hrtId)).toEqual([1]);
    expect(
      await db.person.findUnique({ where: { hrtId: personAtLocation2().id } }),
    ).toBeNull();
    expect((await events()).at(-1)).toMatchObject({
      action: "hrt.sync.succeeded",
      summary: expect.stringContaining(
        "Left out 1 location in states STATE_TIME_ZONES doesn't list (Otago), with their people.",
      ) as string,
      details: expect.objectContaining({
        locationsSkipped: 1,
        statesSkipped: "Otago",
      }) as unknown,
    });
    expect(logLines).toContainEqual(
      expect.objectContaining({
        level: "warn",
        msg: "HRT locations skipped: their states aren't in the map",
        locations: 1,
        states: "Otago",
      }),
    );
  });

  test("one synced before is made inactive, with its people", async () => {
    await sync();
    hrt.answer("/api/locations", { body: locationsWithStates({ 2: "Otago" }) });

    expect((await sync()).ok).toBe(true);

    expect(
      await db.location.findUniqueOrThrow({ where: { hrtId: 2 } }),
    ).toMatchObject({ isActive: false });
    expect(await person(personAtLocation2().id)).toMatchObject({
      isActive: false,
    });
  });

  test("however many there are, the summary fits the audit log", async () => {
    const north = standInData()["/api/locations"].find((l) => l.id === 1);
    if (!north) throw new Error("the stand-in has location 1");
    hrt.answer("/api/locations", {
      body: [
        north,
        ...Array.from({ length: 8 }, (_, n) => ({
          ...north,
          id: 100 + n,
          name: `Far away ${String(n)}`,
          state: `A very long state name number ${String(n)}`,
        })),
      ],
    });

    const outcome = await sync();

    expect(outcome.ok).toBe(true);
    const summary = (await events()).at(-1)?.summary ?? "";
    expect(summary).toContain("and 3 more");
    expect(summary.length).toBeLessThanOrEqual(500);
  });
});

describe("a failed sync", () => {
  async function expectNothingChanged(
    before: Awaited<ReturnType<typeof contents>>,
  ) {
    expect(await contents()).toEqual(before);
  }

  test("if no location's state is in the map, the whole sync fails and nothing changes", async () => {
    await sync();
    const before = await contents();
    hrt.answer("/api/locations", {
      body: locationsWithStates({ 1: "Otago", 2: "Canterbury" }),
    });
    withEmployees(employees().map((e) => ({ ...e, title: "Changed" })));
    const outcome = await sync();
    expect(outcome).toMatchObject({
      ok: false,
      reason: "bad_data",
      message:
        "None of HRT's locations has a state STATE_TIME_ZONES lists (HRT's states: Canterbury, Otago).",
    });
    await expectNothingChanged(before);
    expect((await events()).at(-1)).toMatchObject({
      action: "hrt.sync.failed",
      details: expect.objectContaining({ reason: "bad_data" }) as unknown,
    });
  });

  test("HRT failing leaves yesterday's data, and an event says why", async () => {
    await sync();
    const before = await contents();
    hrt.answer("/api/employees?activeOnly=true", { status: 500, body: {} });
    const outcome = await sync();
    expect(outcome).toMatchObject({ ok: false, reason: "http_error" });
    await expectNothingChanged(before);
    expect((await events()).at(-1)).toMatchObject({
      action: "hrt.sync.failed",
      summary:
        "The HRT sync failed, so nothing was changed. HRT answered /api/employees?activeOnly=true with status 500. HRT also answers 500 when this key's daily limit is used up, so check that first.",
    });
    expect(await readSetting(db, "HRT_LAST_SYNC_SUCCEEDED_AT")).toBe(
      NOW.toISOString(),
    );
  });

  test("a failure while saving rolls every write back", async () => {
    await sync();
    const before = await contents();
    const eventsBefore = (await events()).length;
    // Alex changed and Jo gone: both must be undone.
    const { alex, sam } = three();
    withEmployees([{ ...alex, title: "Changed" }, sam]);
    const outcome = await sync(() => {
      throw new Error("disk full");
    });
    expect(outcome).toMatchObject({ ok: false, reason: "internal" });
    await expectNothingChanged(before);
    // Only the failure's own event was added.
    const after = await events();
    expect(after).toHaveLength(eventsBefore + 1);
    expect(after.at(-1)).toMatchObject({ action: "hrt.sync.failed" });
    expect(logLines).toContainEqual(
      expect.objectContaining({
        msg: "HRT sync failed",
        reason: "internal",
        errorMessage: "disk full",
      }),
    );
  });

  test("another request's write during a sync that rolls back is kept (D39)", async () => {
    let outside: Promise<unknown> = Promise.resolve();
    const outcome = await sync(() => {
      // Sent while the sync's transaction is open, as a request would be.
      outside = db.setting
        .create({
          data: {
            key: "WRITTEN_DURING_SYNC",
            value: "kept",
            updatedBy: "test",
          },
        })
        .then(() => undefined);
      throw new Error("disk full");
    });
    await outside;

    expect(outcome).toMatchObject({ ok: false, reason: "internal" });
    expect(
      await db.setting.findUnique({ where: { key: "WRITTEN_DURING_SYNC" } }),
    ).toMatchObject({ value: "kept" });
  });

  test("never logs or records the key, a mobile number or anything HRT sent", async () => {
    await sync();
    hrt.answer("/api/users", { status: 401, body: {} });
    await sync();
    const everything = JSON.stringify([logLines, await events()]);
    expect(everything).not.toContain(STAND_IN_KEY);
    expect(everything).not.toContain("0400 000 000");
    expect(everything).not.toContain("Invented note");
  });
});
