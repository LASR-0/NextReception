import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Button,
  ButtonList,
  ErrorResponse,
  type SaveButtonRequest,
} from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// The button routes (brief 2, D2) through the whole app, as a browser
// reaches them through Caddy. Every name here is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 102_400,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(),
  superUserEmails: new Set(),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  organisationThemeFile: null,
  signOutUrl: null,
  signOutCookies: null,
  dashboardDir: null,
  filesDir: "/unused-files",
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};
const logger = createLogger({ level: "error", write: () => undefined });
const noSync = {
  runNow: () => false,
  status: () =>
    Promise.resolve({
      running: false,
      runningSince: null,
      lastSucceededAt: null,
      lastRun: null,
    }),
};

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: noSync,
  });
  server = createApp(config, { logger, api }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
});

const syncedAt = new Date("2026-12-01T00:00:00Z");
let nextHrtId = 100;
const hrtId = () => (nextHrtId += 1);

async function addSite(showSignOutButton = true) {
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
  return db.site.create({
    data: {
      locationId: location.id,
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
      showSignOutButton,
      wakeEnabled: true,
      idleTimeoutSeconds: 30,
    },
  });
}

async function addPerson(firstName: string, isActive = true) {
  const department = await db.department.create({
    data: {
      hrtId: hrtId(),
      name: "Workshop",
      level: 0,
      isActive: true,
      syncedAt,
    },
  });
  const location = await db.location.create({
    data: {
      hrtId: hrtId(),
      name: "Example South",
      state: "WA",
      timezone: "Australia/Perth",
      isActive: true,
      syncedAt,
    },
  });
  return db.person.create({
    data: {
      hrtId: hrtId(),
      firstName,
      lastName: "Example",
      legalFirstName: firstName,
      legalLastName: "Example",
      title: "Technician",
      departmentId: department.id,
      locationId: location.id,
      isActive,
      derivedEmail: `${firstName.toLowerCase()}.example@example.org`,
      syncedAt,
    },
  });
}

type Field = SaveButtonRequest["fields"][number];
const question = (type: Field["type"], extra: Partial<Field> = {}): Field => ({
  type,
  title: `The ${type} question`,
  placeholder: null,
  required: true,
  isActive: true,
  ...extra,
});

const buttonBase = {
  internalName: "Help",
  label: "I need help",
  description: "Not sure who to see",
  iconPreset: "INFO",
  hostScope: null,
  defaultVisitMinutes: null,
  thanksHeader: "Thanks",
  thanksBody: "Someone will be with you soon.",
  returningVisitors: false,
  deliveryDirections: null,
  fields: [],
  couriers: [],
  recipients: [],
} satisfies Omit<SaveButtonRequest, "type">;

const notify = (personId: number): SaveButtonRequest => ({
  ...buttonBase,
  type: "NOTIFY",
  fields: [question("FULL_NAME"), question("COMPANY", { required: false })],
  recipients: [{ kind: "PERSON", personId, role: "RECIPIENT" }],
});
const checkIn = (): SaveButtonRequest => ({
  ...buttonBase,
  type: "CHECK_IN",
  internalName: "Visitor",
  label: "Visiting someone",
  hostScope: "BOTH",
  returningVisitors: true,
  fields: [
    question("EMAIL"),
    question("FULL_NAME"),
    question("HOST"),
    question("CHOICE", { options: ["Yes", "No"] }),
  ],
});
const delivery = (personId: number): SaveButtonRequest => ({
  ...buttonBase,
  type: "DELIVERY",
  internalName: "Delivery",
  label: "A delivery",
  // Example Food goes to the person the driver picks (D66).
  hostScope: "BOTH",
  fields: [question("FULL_NAME"), question("COURIER"), question("HOST")],
  couriers: [
    { name: "Example Freight", routing: "DISPATCH", isActive: true },
    { name: "Example Food", routing: "RECIPIENT", isActive: true },
  ],
  recipients: [{ kind: "PERSON", personId, role: "RECIPIENT" }],
  deliveryDirections: "Drive round to the back.",
});
const signOut = (): SaveButtonRequest => ({
  ...buttonBase,
  type: "SIGN_OUT",
  internalName: "Sign out",
  label: "Sign out",
  description: null,
  iconPreset: "SIGN_OUT",
});

// A request as Caddy passes it on, from this person's dashboard.
const call = (
  method: string,
  path: string,
  body?: unknown,
  {
    email = "admin@example.org",
    headers = {},
  }: { email?: string; headers?: Record<string, string> } = {},
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const create = (siteId: number, body: unknown, options?: object) =>
  call("POST", `/api/sites/${String(siteId)}/buttons`, body, options);
const save = (id: number, body: unknown, options?: object) =>
  call("PUT", `/api/buttons/${String(id)}`, body, options);
const errorOf = async (response: Response) =>
  ErrorResponse.parse(await response.json()).error;
async function created(siteId: number, body: SaveButtonRequest) {
  const response = await create(siteId, body);
  expect(response.status).toBe(201);
  return Button.parse(await response.json());
}

// Everything a refused change must leave as it was.
const snapshot = async () => ({
  buttons: await db.button.findMany({ orderBy: { id: "asc" } }),
  fields: await db.buttonField.findMany({ orderBy: { id: "asc" } }),
  couriers: await db.deliveryCompany.findMany({ orderBy: { id: "asc" } }),
  recipients: await db.buttonRecipient.findMany({ orderBy: { id: "asc" } }),
  events: await db.auditEvent.count(),
});
async function nothingSaved(change: () => Promise<Response>) {
  const before = await snapshot();
  const response = await change();
  expect(await snapshot()).toEqual(before);
  return response;
}

describe("POST /api/sites/:id/buttons", () => {
  test("adds a whole button, active, at the end of the list, with one audit event", async () => {
    const site = await addSite();
    const person = await addPerson("Sam");
    const first = await created(site.id, notify(person.id));
    const events = await db.auditEvent.count();
    const second = await created(site.id, delivery(person.id));

    expect([first.position, second.position]).toEqual([0, 1]);
    expect(second).toMatchObject({
      siteId: site.id,
      type: "DELIVERY",
      isActive: true,
      deliveryDirections: "Drive round to the back.",
      hostScope: "BOTH",
      fields: [{ type: "FULL_NAME" }, { type: "COURIER" }, { type: "HOST" }],
      couriers: [
        { name: "Example Freight", routing: "DISPATCH", isActive: true },
        { name: "Example Food", routing: "RECIPIENT", isActive: true },
      ],
      recipients: [
        {
          role: "RECIPIENT",
          person: {
            id: person.id,
            name: "Sam Example",
            departmentName: "Workshop",
            locationName: "Example South",
            isActive: true,
          },
        },
      ],
    });
    expect(await db.auditEvent.count()).toBe(events + 1);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({
      actor: "admin@example.org",
      action: "button.created",
      entity: "Button",
      entityId: String(second.id),
      summary: 'Button "A delivery" added to site "Example North"',
      details: {
        siteId: site.id,
        type: "DELIVERY",
        fields: 3,
        couriers: 2,
        recipients: 1,
      },
    });
  });

  test("keeps a choice question's answers, and gives other questions none", async () => {
    const site = await addSite();
    const button = await created(site.id, checkIn());
    expect(button.fields.map((f) => f.options)).toEqual([
      undefined,
      undefined,
      undefined,
      ["Yes", "No"],
    ]);
  });

  test("keeps a question switched off, and asks it once switched on (D67)", async () => {
    const site = await addSite();
    const body = checkIn();
    body.fields.push(question("DATE", { isActive: false }));
    const button = await created(site.id, body);
    expect(button.fields.map((f) => [f.type, f.isActive])).toEqual([
      ["EMAIL", true],
      ["FULL_NAME", true],
      ["HOST", true],
      ["CHOICE", true],
      ["DATE", false],
    ]);
    const on = button.fields.map((field) => ({ ...field, isActive: true }));
    const response = await save(button.id, { ...body, fields: on });
    expect(response.status).toBe(200);
    expect(
      Button.parse(await response.json()).fields.map((f) => f.isActive),
    ).toEqual([true, true, true, true, true]);
  });

  test("answers 404 for a site that doesn't exist", async () => {
    const response = await nothingSaved(() => create(999_999, checkIn()));
    expect(response.status).toBe(404);
  });
});

describe("refuses a button breaking a rule, naming it, with nothing saved", () => {
  // The rules of brief 2's section 4 (each has a contract test too), then
  // the ones that need the database.
  test.each<[string, () => SaveButtonRequest, string]>([
    [
      "check_in_needs_host_scope",
      () => ({ ...checkIn(), hostScope: null }),
      "hostScope",
    ],
    [
      "check_in_needs_host_question",
      () => ({
        ...checkIn(),
        fields: checkIn().fields.filter((f) => f.type !== "HOST"),
      }),
      "fields",
    ],
    [
      "delivery_needs_courier_question",
      () => ({
        ...delivery(0),
        recipients: [],
        couriers: [
          { name: "Example Food", routing: "RECIPIENT", isActive: true },
        ],
        fields: [question("FULL_NAME"), question("HOST")],
      }),
      "fields",
    ],
    [
      "delivery_needs_a_courier",
      () => ({ ...delivery(0), recipients: [], couriers: [] }),
      "couriers",
    ],
    [
      "notify_needs_a_recipient",
      () => ({ ...notify(0), recipients: [] }),
      "recipients",
    ],
    [
      "dispatch_needs_a_recipient",
      () => ({ ...delivery(0), recipients: [] }),
      "recipients",
    ],
    [
      "sign_out_asks_nothing",
      () => ({ ...signOut(), fields: [question("TEXT")] }),
      "fields",
    ],
    [
      "description_required",
      () => ({ ...checkIn(), description: null }),
      "description",
    ],
    [
      "needs_full_name_question",
      () => ({
        ...checkIn(),
        fields: checkIn().fields.filter((f) => f.type !== "FULL_NAME"),
      }),
      "fields",
    ],
    [
      "full_name_required",
      () => ({
        ...checkIn(),
        fields: checkIn().fields.map((f) =>
          f.type === "FULL_NAME" ? { ...f, required: false } : f,
        ),
      }),
      "fields[1].required",
    ],
    [
      "returning_visitors_need_email",
      () => ({
        ...checkIn(),
        fields: checkIn().fields.filter((f) => f.type !== "EMAIL"),
      }),
      "returningVisitors",
    ],
    [
      "email_comes_first",
      () => ({
        ...checkIn(),
        fields: [...checkIn().fields.slice(1), question("EMAIL")],
      }),
      "fields[3].type",
    ],
    [
      "choice_needs_two_options",
      () => ({
        ...checkIn(),
        fields: [...checkIn().fields, question("CHOICE", { options: ["Yes"] })],
      }),
      "fields[4].options",
    ],
    [
      "options_only_on_choice",
      () => ({
        ...checkIn(),
        fields: [
          ...checkIn().fields,
          question("TEXT", { options: ["A", "B"] }),
        ],
      }),
      "fields[4].options",
    ],
    [
      "question_asked_twice",
      () => ({
        ...checkIn(),
        fields: [...checkIn().fields, question("FULL_NAME")],
      }),
      "fields[4].type",
    ],
  ])("%s", async (rule, button, path) => {
    const site = await addSite();
    const response = await nothingSaved(() => create(site.id, button()));
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.details).toEqual([{ path, rule }]);
    expect(error.message).toMatch(/^[A-Z].+\.$/);
  });

  test("person_not_found", async () => {
    const site = await addSite();
    const response = await nothingSaved(() => create(site.id, notify(999_999)));
    expect((await errorOf(response)).details).toEqual([
      { path: "recipients[0].personId", rule: "person_not_found" },
    ]);
  });

  test("person_inactive, for someone not already listed", async () => {
    const site = await addSite();
    const gone = await addPerson("Gone", false);
    const response = await nothingSaved(() => create(site.id, notify(gone.id)));
    expect((await errorOf(response)).details).toEqual([
      { path: "recipients[0].personId", rule: "person_inactive" },
    ]);
  });

  test("not_this_buttons, for a question or courier of another button", async () => {
    const site = await addSite();
    const person = await addPerson("Sam");
    const other = await created(site.id, delivery(person.id));
    const mine = await created(site.id, delivery(person.id));
    const body = {
      ...delivery(person.id),
      fields: [
        { ...question("FULL_NAME"), id: other.fields[0]?.id },
        question("COURIER"),
      ],
      couriers: [
        { ...delivery(person.id).couriers[0], id: other.couriers[0]?.id },
      ],
    };
    const response = await nothingSaved(() => save(mine.id, body));
    expect((await errorOf(response)).details).toEqual([
      { path: "fields[0].id", rule: "not_this_buttons" },
      { path: "couriers[0].id", rule: "not_this_buttons" },
    ]);
  });

  test("one_sign_out_per_site", async () => {
    const site = await addSite();
    await created(site.id, signOut());
    const response = await nothingSaved(() => create(site.id, signOut()));
    expect((await errorOf(response)).details).toEqual([
      { path: "type", rule: "one_sign_out_per_site" },
    ]);
    // Another site can have its own.
    expect((await create((await addSite()).id, signOut())).status).toBe(201);
  });

  test("needs_a_way_to_sign_out: the only sign-out button can't change type while the home screen's is hidden", async () => {
    const site = await addSite(false);
    const button = await created(site.id, signOut());
    const response = await nothingSaved(() => save(button.id, checkIn()));
    expect((await errorOf(response)).details).toEqual([
      { path: "type", rule: "needs_a_way_to_sign_out" },
    ]);
    // With the home screen's showing, it can.
    await db.site.update({
      where: { id: site.id },
      data: { showSignOutButton: true },
    });
    expect((await save(button.id, checkIn())).status).toBe(200);
  });

  test("names the contract's and the database's problems apart: the body first", async () => {
    const site = await addSite();
    const response = await nothingSaved(() =>
      create(site.id, { ...notify(999_999), description: null }),
    );
    // The body is refused before the database is asked.
    expect((await errorOf(response)).details).toEqual([
      { path: "description", rule: "description_required" },
    ]);
  });
});

describe("PUT /api/buttons/:id", () => {
  test("keeps the questions and couriers sent with their ids, adds and deletes the rest, in the order sent", async () => {
    const site = await addSite();
    const person = await addPerson("Sam");
    const button = await created(site.id, delivery(person.id));
    const [fullName, courierQuestion] = button.fields;
    const [freight, food] = button.couriers;

    const response = await save(button.id, {
      ...delivery(person.id),
      label: "Deliveries",
      fields: [
        {
          ...question("COURIER", { title: "Who's it for?" }),
          id: courierQuestion?.id,
        },
        { ...question("FULL_NAME"), id: fullName?.id },
        question("PHONE", { required: false }),
      ],
      couriers: [
        {
          id: food?.id,
          name: "Example Food",
          routing: "RECIPIENT",
          isActive: false,
        },
        { name: "Example Post", routing: "DISPATCH", isActive: true },
      ],
    });
    expect(response.status).toBe(200);
    const saved = Button.parse(await response.json());
    expect(saved.label).toBe("Deliveries");
    expect(saved.fields.map((f) => [f.id, f.type, f.title])).toEqual([
      [courierQuestion?.id, "COURIER", "Who's it for?"],
      [fullName?.id, "FULL_NAME", "The FULL_NAME question"],
      [expect.any(Number), "PHONE", "The PHONE question"],
    ]);
    expect(saved.couriers.map((c) => [c.id, c.name, c.isActive])).toEqual([
      [food?.id, "Example Food", false],
      [expect.any(Number), "Example Post", true],
    ]);
    expect(await db.deliveryCompany.count({ where: { id: freight?.id } })).toBe(
      0,
    );
    const positions = await db.buttonField.findMany({
      where: { buttonId: button.id },
      orderBy: { position: "asc" },
    });
    expect(positions.map((f) => f.position)).toEqual([0, 1, 2]);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({
      action: "button.saved",
      entityId: String(button.id),
      summary: 'Button "Deliveries" saved',
    });
  });

  test("lists a recipient made inactive by the sync, flagged, and keeps them on a save", async () => {
    const site = await addSite();
    const leaving = await addPerson("Robin");
    const staying = await addPerson("Alex");
    const body: SaveButtonRequest = {
      ...notify(leaving.id),
      recipients: [
        { kind: "PERSON", personId: leaving.id, role: "RECIPIENT" },
        { kind: "PERSON", personId: staying.id, role: "RECIPIENT" },
        { kind: "PERSON", personId: staying.id, role: "FALLBACK" },
      ],
    };
    const button = await created(site.id, body);
    await db.person.update({
      where: { id: leaving.id },
      data: { isActive: false },
    });

    const listed = Button.parse(
      await (await call("GET", `/api/buttons/${String(button.id)}`)).json(),
    );
    expect(
      listed.recipients.map((r) =>
        r.kind === "PERSON" ? [r.role, r.person.name, r.person.isActive] : r,
      ),
    ).toEqual([
      ["RECIPIENT", "Alex Example", true],
      ["RECIPIENT", "Robin Example", false],
      ["FALLBACK", "Alex Example", true],
    ]);

    // Saving with them still listed keeps them; in a new role, refused.
    expect((await save(button.id, body)).status).toBe(200);
    const moved = {
      ...body,
      recipients: [
        ...body.recipients,
        { kind: "PERSON", personId: leaving.id, role: "FALLBACK" },
      ],
    };
    const response = await nothingSaved(() => save(button.id, moved));
    expect((await errorOf(response)).details).toEqual([
      { path: "recipients[3].personId", rule: "person_inactive" },
    ]);
  });

  test("answers 404 for a button that doesn't exist", async () => {
    const response = await nothingSaved(() => save(999_999, checkIn()));
    expect(response.status).toBe(404);
    expect((await errorOf(response)).message).toBe(
      "There's no button with that id.",
    );
  });
});

describe("GET", () => {
  test("lists a site's buttons in order, active or not, and gives each", async () => {
    const site = await addSite();
    const person = await addPerson("Sam");
    const first = await created(site.id, checkIn());
    const second = await created(site.id, notify(person.id));
    await db.button.update({
      where: { id: second.id },
      data: { isActive: false },
    });

    const list = ButtonList.parse(
      await (await call("GET", `/api/sites/${String(site.id)}/buttons`)).json(),
    );
    expect(list.buttons.map((b) => [b.id, b.isActive])).toEqual([
      [first.id, true],
      [second.id, false],
    ]);
    const one = await call("GET", `/api/buttons/${String(first.id)}`);
    expect(Button.parse(await one.json())).toEqual(first);
  });

  test("answers 404 for a site or button that doesn't exist", async () => {
    expect((await call("GET", "/api/sites/999999/buttons")).status).toBe(404);
    expect((await call("GET", "/api/buttons/abc")).status).toBe(404);
  });
});

describe("admins only, from the dashboard", () => {
  test.each([
    ["GET", "/api/sites/1/buttons"],
    ["POST", "/api/sites/1/buttons"],
    ["GET", "/api/buttons/1"],
    ["PUT", "/api/buttons/1"],
  ])(
    "%s %s refuses a staff member who isn't an admin",
    async (method, path) => {
      const body = method === "GET" ? undefined : checkIn();
      const response = await nothingSaved(() =>
        call(method, path, body, { email: "staff@example.org" }),
      );
      expect(response.status).toBe(403);
    },
  );

  test("refuses a change from another site (CSRF)", async () => {
    const site = await addSite();
    const response = await nothingSaved(() =>
      create(site.id, checkIn(), {
        headers: { "Sec-Fetch-Site": "cross-site" },
      }),
    );
    expect(response.status).toBe(403);
  });
});

// Three buttons at a new site: sign-in, notify and sign-out, in that order.
async function threeButtons(showSignOutButton = true) {
  const site = await addSite(showSignOutButton);
  const person = await addPerson("Sam");
  const a = await created(site.id, checkIn());
  const b = await created(site.id, notify(person.id));
  const c = await created(site.id, signOut());
  return { site, ids: [a.id, b.id, c.id] as const };
}
const order = (siteId: number, buttonIds: unknown) =>
  call("PUT", `/api/sites/${String(siteId)}/buttons/order`, { buttonIds });
const positions = async (siteId: number) =>
  (
    await db.button.findMany({
      where: { siteId },
      orderBy: { position: "asc" },
      select: { id: true, position: true },
    })
  ).map((b) => [b.id, b.position]);

describe("PUT /api/sites/:id/buttons/order", () => {
  test("puts the buttons in the order sent, at 0, 1, 2, with one audit event", async () => {
    const { site, ids } = await threeButtons();
    const [a, b, c] = ids;
    const before = await db.auditEvent.count();
    const response = await order(site.id, [c, a, b]);
    expect(response.status).toBe(200);
    const list = ButtonList.parse(await response.json());
    expect(list.buttons.map((x) => [x.id, x.position])).toEqual([
      [c, 0],
      [a, 1],
      [b, 2],
    ]);
    expect(await positions(site.id)).toEqual([
      [c, 0],
      [a, 1],
      [b, 2],
    ]);
    expect(await db.auditEvent.count()).toBe(before + 1);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({
      action: "buttons.reordered",
      entity: "Site",
      entityId: String(site.id),
      details: { order: `${String(c)}, ${String(a)}, ${String(b)}` },
    });
  });

  test("includes inactive buttons", async () => {
    const { site, ids } = await threeButtons();
    const [a, b, c] = ids;
    await call("POST", `/api/buttons/${String(b)}/deactivate`);
    expect((await order(site.id, [b, c, a])).status).toBe(200);
    expect(await positions(site.id)).toEqual([
      [b, 0],
      [c, 1],
      [a, 2],
    ]);
  });

  test.each<
    [
      string,
      (ids: readonly number[], other: number) => number[],
      { path: string; rule: string }[],
    ]
  >([
    [
      "leaves out a button",
      ([a, b]) => [a ?? 0, b ?? 0],
      [{ path: "buttonIds", rule: "order_leaves_out" }],
    ],
    [
      "repeats a button",
      ([a, b, c]) => [a ?? 0, b ?? 0, c ?? 0, a ?? 0],
      [{ path: "buttonIds[3]", rule: "listed_twice" }],
    ],
    [
      "adds another site's button",
      ([a, b, c], other) => [a ?? 0, b ?? 0, c ?? 0, other],
      [{ path: "buttonIds[3]", rule: "not_this_sites" }],
    ],
    [
      "swaps one for another site's",
      ([a, b], other) => [a ?? 0, b ?? 0, other],
      [
        { path: "buttonIds[2]", rule: "not_this_sites" },
        { path: "buttonIds", rule: "order_leaves_out" },
      ],
    ],
  ])(
    "refuses an order that %s, with nothing saved",
    async (_case, make, details) => {
      const { site, ids } = await threeButtons();
      const other = await created((await addSite()).id, checkIn());
      const response = await nothingSaved(() =>
        order(site.id, make(ids, other.id)),
      );
      expect(response.status).toBe(400);
      expect((await errorOf(response)).details).toEqual(details);
    },
  );

  test("answers 404 for a site that doesn't exist", async () => {
    expect((await order(999_999, [1])).status).toBe(404);
  });
});

describe("deactivate and reactivate", () => {
  const act = (id: number, action: string) =>
    call("POST", `/api/buttons/${String(id)}/${action}`);

  test("takes a button off the kiosk and puts it back, each with an audit event", async () => {
    const { ids } = await threeButtons();
    const [a] = ids;
    const off = await act(a, "deactivate");
    expect(off.status).toBe(200);
    expect(Button.parse(await off.json()).isActive).toBe(false);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({ action: "button.deactivated", entityId: String(a) });

    const on = await act(a, "reactivate");
    expect(Button.parse(await on.json()).isActive).toBe(true);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({ action: "button.reactivated", entityId: String(a) });
  });

  test("changes nothing for a button already so", async () => {
    const { ids } = await threeButtons();
    const [a] = ids;
    const response = await nothingSaved(() => act(a, "reactivate"));
    expect(response.status).toBe(200);
  });

  test("refuses taking off the only sign-out while the home screen's is hidden (D46)", async () => {
    const { site, ids } = await threeButtons(false);
    const signOutId = ids[2];
    const response = await nothingSaved(() => act(signOutId, "deactivate"));
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "conflict",
      details: [{ path: "", rule: "needs_a_way_to_sign_out" }],
    });
    await db.site.update({
      where: { id: site.id },
      data: { showSignOutButton: true },
    });
    expect((await act(signOutId, "deactivate")).status).toBe(200);
  });

  test("a site keeps one sign-out button at most, active or not", async () => {
    const { site, ids } = await threeButtons();
    await act(ids[2], "deactivate");
    const response = await nothingSaved(() => create(site.id, signOut()));
    expect((await errorOf(response)).details).toEqual([
      { path: "type", rule: "one_sign_out_per_site" },
    ]);
    expect((await act(ids[2], "reactivate")).status).toBe(200);
  });

  test("answers 404 for a button that doesn't exist", async () => {
    expect((await act(999_999, "deactivate")).status).toBe(404);
  });
});

describe("DELETE /api/buttons/:id", () => {
  const remove = (id: number) => call("DELETE", `/api/buttons/${String(id)}`);

  test("deletes the button and its lists, moving the rest up, with one audit event", async () => {
    const site = await addSite();
    const person = await addPerson("Sam");
    const a = await created(site.id, checkIn());
    const b = await created(site.id, delivery(person.id));
    const c = await created(site.id, notify(person.id));
    const before = await db.auditEvent.count();

    const response = await remove(b.id);
    expect(response.status).toBe(204);
    expect(await positions(site.id)).toEqual([
      [a.id, 0],
      [c.id, 1],
    ]);
    expect(await db.buttonField.count({ where: { buttonId: b.id } })).toBe(0);
    expect(await db.deliveryCompany.count({ where: { buttonId: b.id } })).toBe(
      0,
    );
    expect(await db.buttonRecipient.count({ where: { buttonId: b.id } })).toBe(
      0,
    );
    expect(await db.person.count({ where: { id: person.id } })).toBe(1);
    expect(await db.auditEvent.count()).toBe(before + 1);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({
      action: "button.deleted",
      entityId: String(b.id),
      summary: 'Button "A delivery" deleted',
      details: {
        siteId: site.id,
        type: "DELIVERY",
        fields: 3,
        couriers: 2,
        recipients: 1,
      },
    });
    expect((await call("GET", `/api/buttons/${String(b.id)}`)).status).toBe(
      404,
    );
  });

  test("refuses deleting the only sign-out while the home screen's is hidden (D46)", async () => {
    const { ids } = await threeButtons(false);
    const response = await nothingSaved(() => remove(ids[2]));
    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual([
      { path: "", rule: "needs_a_way_to_sign_out" },
    ]);
  });

  test("deletes an inactive sign-out button even then", async () => {
    const { site, ids } = await threeButtons();
    await call("POST", `/api/buttons/${String(ids[2])}/deactivate`);
    await db.site.update({
      where: { id: site.id },
      data: { showSignOutButton: false },
    });
    expect((await remove(ids[2])).status).toBe(204);
  });

  test("answers 404 for a button that doesn't exist", async () => {
    expect((await remove(999_999)).status).toBe(404);
  });
});

describe("D3's routes are for admins only, from the dashboard", () => {
  test.each([
    ["PUT", "/api/sites/1/buttons/order", { buttonIds: [1] }],
    ["POST", "/api/buttons/1/deactivate", undefined],
    ["POST", "/api/buttons/1/reactivate", undefined],
    ["DELETE", "/api/buttons/1", undefined],
  ])("%s %s refuses a staff member", async (method, path, body) => {
    const response = await nothingSaved(() =>
      call(method, path, body, { email: "staff@example.org" }),
    );
    expect(response.status).toBe(403);
  });

  test("refuses a delete from another site (CSRF)", async () => {
    const { ids } = await threeButtons();
    const response = await nothingSaved(() =>
      call("DELETE", `/api/buttons/${String(ids[0])}`, undefined, {
        headers: { "Sec-Fetch-Site": "cross-site" },
      }),
    );
    expect(response.status).toBe(403);
  });
});

describe("POST /api/buttons/:id/copy", () => {
  const copy = (id: number, siteId: unknown, options?: object) =>
    call("POST", `/api/buttons/${String(id)}/copy`, { siteId }, options);
  // A button with its ids and place blanked, to compare a copy with it.
  const withoutIds = (b: Button) => ({
    ...b,
    id: 0,
    siteId: 0,
    position: 0,
    fields: b.fields.map((f) => ({ ...f, id: 0 })),
    couriers: b.couriers.map((c) => ({ ...c, id: 0 })),
  });

  test("copies a button and its lists to the end of a site's list, with one audit event", async () => {
    const from = await addSite();
    const to = await addSite();
    const sam = await addPerson("Sam");
    const alex = await addPerson("Alex");
    const there = await created(to.id, checkIn());
    const source = await created(from.id, {
      ...delivery(sam.id),
      couriers: [
        { name: "Example Freight", routing: "DISPATCH", isActive: true },
        { name: "Example Food", routing: "RECIPIENT", isActive: false },
      ],
      recipients: [
        { kind: "PERSON", personId: sam.id, role: "RECIPIENT" },
        { kind: "PERSON", personId: alex.id, role: "FALLBACK" },
      ],
    });
    await call("POST", `/api/buttons/${String(source.id)}/deactivate`);
    await db.person.update({
      where: { id: alex.id },
      data: { isActive: false },
    });
    const before = await db.auditEvent.count();

    const response = await copy(source.id, to.id);
    expect(response.status).toBe(201);
    const made = Button.parse(await response.json());
    const again = Button.parse(
      await (await call("GET", `/api/buttons/${String(source.id)}`)).json(),
    );
    expect(made.siteId).toBe(to.id);
    expect(made.position).toBe(1);
    expect(made.isActive).toBe(false);
    expect(withoutIds(made)).toEqual(withoutIds(again));
    expect(
      made.recipients.map((r) =>
        r.kind === "PERSON" ? [r.person.id, r.person.isActive] : r,
      ),
    ).toEqual([
      [sam.id, true],
      [alex.id, false],
    ]);
    expect(made.fields.map((f) => f.id)).not.toContain(again.fields[0]?.id);
    expect(made.couriers.map((c) => c.id)).not.toContain(again.couriers[0]?.id);
    expect(await positions(to.id)).toEqual([
      [there.id, 0],
      [made.id, 1],
    ]);
    expect(await db.auditEvent.count()).toBe(before + 1);
    expect(
      await db.auditEvent.findFirst({ orderBy: { id: "desc" } }),
    ).toMatchObject({
      action: "button.copied",
      entityId: String(made.id),
      summary: 'Button "A delivery" copied to site "Example North"',
      details: {
        fromButtonId: source.id,
        fromSiteId: from.id,
        fields: 3,
        couriers: 2,
        recipients: 2,
      },
    });
    // The button it came from is as it was.
    expect(
      Button.parse(
        await (await call("GET", `/api/buttons/${String(source.id)}`)).json(),
      ),
    ).toEqual(again);
  });

  test("copies a button within its own site, as a duplicate at the end", async () => {
    const { site, ids } = await threeButtons();
    const response = await copy(ids[0], site.id);
    expect(response.status).toBe(201);
    const made = Button.parse(await response.json());
    expect(await positions(site.id)).toEqual([
      [ids[0], 0],
      [ids[1], 1],
      [ids[2], 2],
      [made.id, 3],
    ]);
  });

  test("copies a sign-out button to a site without one", async () => {
    const { ids } = await threeButtons();
    const to = await addSite();
    const response = await copy(ids[2], to.id);
    expect(response.status).toBe(201);
    expect(Button.parse(await response.json()).type).toBe("SIGN_OUT");
  });

  test("refuses a second sign-out button at a site, active or not", async () => {
    const { site, ids } = await threeButtons();
    await call("POST", `/api/buttons/${String(ids[2])}/deactivate`);
    const response = await nothingSaved(() => copy(ids[2], site.id));
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toMatchObject({
      code: "bad_request",
      details: [{ path: "siteId", rule: "one_sign_out_per_site" }],
    });
  });

  test("refuses a site that doesn't exist", async () => {
    const { ids } = await threeButtons();
    for (const siteId of [999_999, 2_147_483_648]) {
      const response = await nothingSaved(() => copy(ids[0], siteId));
      expect(response.status).toBe(400);
      expect((await errorOf(response)).details?.[0]?.path).toBe("siteId");
    }
  });

  test("refuses a request without a site, or with more", async () => {
    const { ids } = await threeButtons();
    const id = String(ids[0]);
    for (const body of [{}, { siteId: "1" }, { siteId: 1, position: 0 }]) {
      const response = await nothingSaved(() =>
        call("POST", `/api/buttons/${id}/copy`, body),
      );
      expect(response.status).toBe(400);
    }
  });

  test("answers 404 for a button that doesn't exist", async () => {
    const site = await addSite();
    expect((await copy(999_999, site.id)).status).toBe(404);
  });

  test("refuses a staff member who isn't an admin", async () => {
    const { site, ids } = await threeButtons();
    const response = await nothingSaved(() =>
      copy(ids[0], site.id, { email: "staff@example.org" }),
    );
    expect(response.status).toBe(403);
  });

  test("refuses a copy from another site (CSRF)", async () => {
    const { site, ids } = await threeButtons();
    const response = await nothingSaved(() =>
      copy(ids[0], site.id, { headers: { "Sec-Fetch-Site": "cross-site" } }),
    );
    expect(response.status).toBe(403);
  });
});

describe("recipients of each kind (D85)", () => {
  let holderDepartment = 0;
  // Someone active at a location, with an HRT job title.
  async function holder(
    firstName: string,
    title: string,
    locationId: number,
    isActive = true,
  ) {
    if (holderDepartment === 0) {
      holderDepartment = (
        await db.department.create({
          data: {
            hrtId: hrtId(),
            name: "Holders",
            level: 0,
            isActive: true,
            syncedAt,
          },
        })
      ).id;
    }
    return db.person.create({
      data: {
        hrtId: hrtId(),
        firstName,
        lastName: "Holder",
        legalFirstName: firstName,
        legalLastName: "Holder",
        title,
        departmentId: holderDepartment,
        locationId,
        isActive,
        derivedEmail: `${firstName.toLowerCase()}.holder@example.org`,
        syncedAt,
      },
    });
  }
  // A department with these people as its HRT managers.
  async function managedBy(
    name: string,
    managers: readonly { id: number }[],
    isActive = true,
  ) {
    const department = await db.department.create({
      data: { hrtId: hrtId(), name, level: 0, isActive, syncedAt },
    });
    for (const manager of managers) {
      await db.departmentManager.create({
        data: { departmentId: department.id, personId: manager.id, syncedAt },
      });
    }
    return department;
  }
  const tell = (
    ...recipients: SaveButtonRequest["recipients"]
  ): SaveButtonRequest => ({ ...notify(1), recipients });

  test("lists people, then each department with its HRT managers, then each job title with those holding it at the button's site", async () => {
    const site = await addSite();
    const other = await addSite();
    const sam = await addPerson("Sam");
    const lee = await holder("Lee", "Yard Hand", site.locationId);
    const bea = await holder("Bea", " dispatch officer", site.locationId);
    const ash = await holder("Ash", "Dispatch Officer", site.locationId);
    await holder("Cal", "Dispatch Officer", other.locationId);
    await holder("Dee", "Dispatch Officer", site.locationId, false);
    const yards = await managedBy("Yards", [lee]);

    const button = await created(
      site.id,
      tell(
        { kind: "JOB_TITLE", jobTitle: "Dispatch Officer", role: "RECIPIENT" },
        {
          kind: "DEPARTMENT_MANAGERS",
          departmentId: yards.id,
          role: "RECIPIENT",
        },
        { kind: "PERSON", personId: sam.id, role: "RECIPIENT" },
        { kind: "JOB_TITLE", jobTitle: "Yard Hand", role: "FALLBACK" },
      ),
    );
    const named = (people: readonly { id: number }[]) =>
      people.map(({ id }) => expect.objectContaining({ id }) as unknown);
    expect(button.recipients).toEqual([
      {
        kind: "PERSON",
        role: "RECIPIENT",
        person: expect.objectContaining({ id: sam.id }) as unknown,
      },
      {
        kind: "DEPARTMENT_MANAGERS",
        role: "RECIPIENT",
        department: { id: yards.id, name: "Yards", isActive: true },
        managers: named([lee]),
      },
      {
        kind: "JOB_TITLE",
        role: "RECIPIENT",
        jobTitle: "Dispatch Officer",
        people: named([ash, bea]),
      },
      {
        kind: "JOB_TITLE",
        role: "FALLBACK",
        jobTitle: "Yard Hand",
        people: named([lee]),
      },
    ]);
    const rows = await db.buttonRecipient.findMany({
      where: { buttonId: button.id },
      orderBy: { id: "asc" },
    });
    expect(
      rows.map((r) => [r.kind, r.personId, r.departmentId, r.jobTitle]),
    ).toEqual([
      ["JOB_TITLE", null, null, "Dispatch Officer"],
      ["DEPARTMENT_MANAGERS", null, yards.id, null],
      ["PERSON", sam.id, null, null],
      ["JOB_TITLE", null, null, "Yard Hand"],
    ]);
  });

  test("refuses a department that isn't there, isn't active or has no active manager, and a job title no one active at the site holds", async () => {
    const site = await addSite();
    const other = await addSite();
    const left = await holder("Lou", "Forklift Driver", site.locationId, false);
    await holder("Max", "Crane Driver", other.locationId);
    const closed = await managedBy(
      "Closed",
      [await holder("Kim", "Clerk", site.locationId)],
      false,
    );
    const unmanaged = await managedBy("Unmanaged", [left]);
    const response = await nothingSaved(() =>
      create(
        site.id,
        tell(
          {
            kind: "DEPARTMENT_MANAGERS",
            departmentId: 999_999,
            role: "RECIPIENT",
          },
          {
            kind: "DEPARTMENT_MANAGERS",
            departmentId: closed.id,
            role: "RECIPIENT",
          },
          {
            kind: "DEPARTMENT_MANAGERS",
            departmentId: unmanaged.id,
            role: "RECIPIENT",
          },
          { kind: "JOB_TITLE", jobTitle: "Forklift Driver", role: "RECIPIENT" },
          { kind: "JOB_TITLE", jobTitle: "Crane Driver", role: "RECIPIENT" },
        ),
      ),
    );
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.details).toEqual([
      { path: "recipients[0].departmentId", rule: "department_not_found" },
      { path: "recipients[1].departmentId", rule: "department_inactive" },
      { path: "recipients[2].departmentId", rule: "department_has_no_manager" },
      { path: "recipients[3].jobTitle", rule: "job_title_not_held" },
      { path: "recipients[4].jobTitle", rule: "job_title_not_held" },
    ]);
    const alone = await create(
      site.id,
      tell({
        kind: "DEPARTMENT_MANAGERS",
        departmentId: unmanaged.id,
        role: "RECIPIENT",
      }),
    );
    expect((await errorOf(alone)).message).toBe(
      "This department has no manager in HRT, so there's no one to tell. Update the data in HRT, then add it.",
    );
  });

  test("reaches only a department's HRT managers based at the button's site, and refuses one whose managers are all elsewhere (D86)", async () => {
    const site = await addSite();
    const other = await addSite();
    const ola = await holder("Ola", "Planner", site.locationId);
    const ned = await holder("Ned", "Planner", other.locationId);
    const planning = await managedBy("Planning", [ola, ned]);
    const button = await created(
      site.id,
      tell({
        kind: "DEPARTMENT_MANAGERS",
        departmentId: planning.id,
        role: "RECIPIENT",
      }),
    );
    expect(button.recipients).toEqual([
      expect.objectContaining({
        managers: [expect.objectContaining({ id: ola.id })],
      }),
    ]);

    const away = await managedBy("Away", [
      await holder("Viv", "Planner", other.locationId),
    ]);
    const response = await nothingSaved(() =>
      create(
        site.id,
        tell({
          kind: "DEPARTMENT_MANAGERS",
          departmentId: away.id,
          role: "RECIPIENT",
        }),
      ),
    );
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.details).toEqual([
      {
        path: "recipients[0].departmentId",
        rule: "department_has_no_manager_at_site",
      },
    ]);
    expect(error.message).toBe(
      "This department's managers in HRT are all based at other sites, so no one here would be told. Update the data in HRT, then add it.",
    );
    // At the site where its manager is based, it's added.
    const there = await create(
      other.id,
      tell({
        kind: "DEPARTMENT_MANAGERS",
        departmentId: away.id,
        role: "RECIPIENT",
      }),
    );
    expect(there.status).toBe(201);
  });

  test("keeps a department and a job title already listed when HRT changes under them, flagged by who they reach", async () => {
    const site = await addSite();
    const lee = await holder("Lee", "Store Keeper", site.locationId);
    const stores = await managedBy("Stores", [lee]);
    const body = tell(
      {
        kind: "DEPARTMENT_MANAGERS",
        departmentId: stores.id,
        role: "RECIPIENT",
      },
      { kind: "JOB_TITLE", jobTitle: "store keeper", role: "RECIPIENT" },
    );
    const button = await created(site.id, body);
    await db.person.update({
      where: { id: lee.id },
      data: { isActive: false },
    });
    await db.department.update({
      where: { id: stores.id },
      data: { isActive: false },
    });

    const response = await save(button.id, body);
    expect(response.status).toBe(200);
    expect(Button.parse(await response.json()).recipients).toEqual([
      {
        kind: "DEPARTMENT_MANAGERS",
        role: "RECIPIENT",
        department: { id: stores.id, name: "Stores", isActive: false },
        managers: [expect.objectContaining({ id: lee.id, isActive: false })],
      },
      {
        kind: "JOB_TITLE",
        role: "RECIPIENT",
        jobTitle: "store keeper",
        people: [],
      },
    ]);
    // Listed in another role, it's added, so it's refused.
    const added = await save(button.id, {
      ...body,
      recipients: [
        ...body.recipients,
        { kind: "JOB_TITLE", jobTitle: "Store Keeper", role: "FALLBACK" },
      ],
    });
    expect((await errorOf(added)).details).toEqual([
      { path: "recipients[2].jobTitle", rule: "job_title_not_held" },
    ]);
  });

  test("copies a job title as it is, reaching those holding it at the copy's site", async () => {
    const site = await addSite();
    const other = await addSite();
    const ash = await holder("Ash", "Gatehouse Officer", site.locationId);
    const cal = await holder("Cal", "Gatehouse Officer", other.locationId);
    const button = await created(
      site.id,
      tell({
        kind: "JOB_TITLE",
        jobTitle: "Gatehouse Officer",
        role: "RECIPIENT",
      }),
    );
    expect(button.recipients).toMatchObject([{ people: [{ id: ash.id }] }]);

    const response = await call(
      "POST",
      `/api/buttons/${String(button.id)}/copy`,
      {
        siteId: other.id,
      },
    );
    expect(response.status).toBe(201);
    expect(Button.parse(await response.json()).recipients).toMatchObject([
      {
        kind: "JOB_TITLE",
        jobTitle: "Gatehouse Officer",
        people: [{ id: cal.id }],
      },
    ]);
  });
});
