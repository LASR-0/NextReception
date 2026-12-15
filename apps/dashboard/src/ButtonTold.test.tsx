import type {
  ButtonInput,
  Me,
  PersonSummary,
  SiteDepartment,
} from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aButton, onKiosk } from "./test/buttons.js";
import { aPerson } from "./test/people.js";
import {
  type FakeAnswer,
  choose,
  chosenIn,
  fakeApi,
  ok,
  renderAt,
} from "./test/render.js";
import { aSite, previewOf } from "./test/sites.js";

// The button editor's people to tell and couriers (brief 5, G3): who each
// recipient reaches now, picking a person, a department's managers and a
// job title, and a delivery button's couriers and directions. Invented
// organisation, sites, people and buttons.

const north = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const admin: Me = {
  email: "alex.example@example.org",
  name: "Alex Example",
  isAdmin: true,
  hasSiteRole: false,
  personId: null,
  siteId: north.id,
  sites: [north],
};
const site = aSite();

const summary = (
  id: number,
  name: string,
  fields: Partial<PersonSummary> = {},
): PersonSummary => ({
  id,
  name,
  departmentName: "Front office",
  locationName: "Example North",
  isActive: true,
  ...fields,
});
const ana = summary(21, "Ana Example");
const ben = summary(22, "Ben Example");
const cal = summary(23, "Cal Example", { departmentName: "Facilities" });
const eve = summary(40, "Eve Example", { locationName: "Example South" });

const here = [
  aPerson({ id: 21, name: "Ana Example", jobTitle: "Receptionist" }),
  aPerson({ id: 22, name: "Ben Example", jobTitle: "receptionist " }),
  aPerson({ id: 23, name: "Cal Example", jobTitle: "Facilities Manager" }),
  aPerson({
    id: 24,
    name: "Dee Example",
    jobTitle: "Receptionist",
    isActive: false,
  }),
];
const department = (fields: Partial<SiteDepartment>): SiteDepartment => ({
  id: 0,
  name: "",
  parentId: null,
  depth: 0,
  hidden: false,
  managers: [],
  hasHrtManager: true,
  hasManagerAtSite: true,
  onKiosk: true,
  ...fields,
});
const facilities = department({ id: 31, name: "Facilities", managers: [cal] });
const finance = department({
  id: 32,
  name: "Finance",
  managers: [eve],
  hasManagerAtSite: false,
  onKiosk: false,
});

const help = aButton({
  id: 3,
  type: "NOTIFY",
  label: "I need assistance",
  internalName: "Assistance",
  description: "Not sure who to see",
  iconPreset: "QUESTION",
  hostScope: null,
  fields: [
    {
      id: 11,
      type: "FULL_NAME",
      title: "What's your full name?",
      placeholder: null,
      required: true,
      isActive: true,
    },
  ],
  recipients: [
    {
      kind: "JOB_TITLE",
      role: "RECIPIENT",
      jobTitle: "Receptionist",
      people: [ana, ben],
    },
    {
      kind: "DEPARTMENT_MANAGERS",
      role: "FALLBACK",
      department: { id: 31, name: "Facilities", isActive: true },
      managers: [cal],
    },
  ],
});
const deliveries = aButton({
  id: 5,
  type: "DELIVERY",
  label: "Deliveries",
  internalName: "Deliveries",
  description: "Dropping something off",
  iconPreset: "PACKAGE",
  hostScope: null,
  fields: [
    {
      id: 12,
      type: "COURIER",
      title: "Which courier are you with?",
      placeholder: null,
      required: true,
      isActive: true,
    },
  ],
  couriers: [
    {
      id: 51,
      name: "Speedy Parcels",
      routing: "DISPATCH",
      isActive: true,
      logoImageId: null,
    },
  ],
  recipients: [{ kind: "PERSON", role: "RECIPIENT", person: ana }],
});
const signOut = aButton({
  id: 4,
  type: "SIGN_OUT",
  label: "Sign out",
  internalName: "Sign out",
  description: null,
  iconPreset: "SIGN_OUT",
  hostScope: null,
});

function signedInAs(me: Me, answers: Record<string, FakeAnswer> = {}) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/sites/1": ok(site),
    "/api/sites/1/buttons": ok({ buttons: [help, deliveries, signOut] }),
    "/api/buttons/3": ok(help),
    "/api/buttons/5": ok(deliveries),
    "/api/sites/1/kiosk-config": ok({
      ...previewOf(site),
      buttons: [help, deliveries, signOut].map(onKiosk),
    }),
    "/api/sites/1/people": ok({
      siteId: 1,
      today: "2026-12-14",
      people: here,
    }),
    "/api/sites/1/departments": ok({ departments: [facilities, finance] }),
    "/api/people?query=eve&siteId=1": ok({ people: [eve], more: false }),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const editor = (name: string) => screen.findByRole("form", { name });
const region = (name: string) => screen.getByRole("region", { name });
const row = (list: string, name: string) =>
  within(screen.getByRole("list", { name: list })).getByRole("listitem", {
    name,
  });
const options = async () =>
  (await screen.findAllByRole("option")).map((option) => [
    option.textContent.trim(),
    option.getAttribute("aria-disabled") === "true",
  ]);
function sent(asked: string[], call: string): ButtonInput {
  const last = asked.filter((a) => a.startsWith(`${call} `)).at(-1);
  if (last === undefined) throw new Error(`${call} wasn't asked for`);
  return JSON.parse(last.slice(call.length + 1)) as ButtonInput;
}

test("shows who a notify button tells, and adds one of each kind", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin, { "PUT /api/buttons/3": ok(help) });
  renderAt("/kiosk/buttons/3?site=1");
  const form = await editor("Edit I need assistance");

  const receptionists = row("Who's told", "Receptionist");
  expect(within(receptionists).getByText("Job title")).toBeDefined();
  expect(
    within(receptionists).getByText("Reaches Ana Example and Ben Example"),
  ).toBeDefined();
  expect(
    within(row("If nobody is left to tell", "Facilities")).getByText(
      "Reaches Cal Example",
    ),
  ).toBeDefined();
  // A notify button has no host to pick, nor a courier.
  expect(
    within(form).queryByRole("button", { name: /^Visitors can pick/ }),
  ).toBeNull();
  expect(
    within(form).queryByRole("button", { name: "Add courier" }),
  ).toBeNull();

  // A person, by name, from anywhere.
  const told = region("Who's told");
  await user.click(within(told).getByRole("button", { name: "Add a person" }));
  await user.type(
    await screen.findByRole("combobox", { name: "Search by name" }),
    "eve",
  );
  await user.click(await screen.findByRole("option", { name: /Eve Example/ }));
  expect(row("Who's told", "Eve Example")).toBeDefined();

  // A department's managers based here; one with none here can't be.
  await waitFor(() => {
    expect(
      within(told).getByRole<HTMLButtonElement>("button", {
        name: "Add a department",
      }).disabled,
    ).toBe(false);
  });
  await user.click(
    within(told).getByRole("button", { name: "Add a department" }),
  );
  expect(await options()).toEqual([
    ["FacilitiesManagers here: Cal Example", false],
    ["FinanceNo manager based here in HRT", true],
  ]);
  await user.click(screen.getByRole("option", { name: /Facilities/ }));
  expect(
    within(row("Who's told", "Facilities")).getByText("Reaches Cal Example"),
  ).toBeDefined();

  // A job title held here, by its active holders, case aside.
  const fallback = region("If nobody is left to tell");
  await user.click(
    within(fallback).getByRole("button", { name: "Add a job title" }),
  );
  expect(await options()).toEqual([
    ["Facilities Manager1 person here: Cal Example", false],
    ["Receptionist2 people here", false],
  ]);
  await user.click(screen.getByRole("option", { name: /Facilities Manager/ }));

  await user.click(
    within(told).getByRole("button", { name: "Remove Receptionist" }),
  );
  await user.click(within(form).getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(asked.some((a) => a.startsWith("PUT /api/buttons/3 "))).toBe(true);
  });
  expect(sent(asked, "PUT /api/buttons/3").recipients).toEqual([
    { kind: "DEPARTMENT_MANAGERS", departmentId: 31, role: "FALLBACK" },
    { kind: "PERSON", personId: 40, role: "RECIPIENT" },
    { kind: "DEPARTMENT_MANAGERS", departmentId: 31, role: "RECIPIENT" },
    { kind: "JOB_TITLE", jobTitle: "Facilities Manager", role: "FALLBACK" },
  ]);
});

test("says when one reaches nobody here, and puts the rules' refusal on the list", async () => {
  const user = userEvent.setup();
  const copied = {
    ...help,
    recipients: [
      {
        kind: "JOB_TITLE" as const,
        role: "RECIPIENT" as const,
        jobTitle: "Security",
        people: [],
      },
    ],
  };
  signedInAs(admin, {
    "/api/buttons/3": ok(copied),
    "PUT /api/buttons/3": {
      status: 400,
      body: {
        error: {
          code: "bad_request",
          message: "A notify button needs at least one person to tell.",
          requestId: "req-1",
          details: [{ path: "recipients", rule: "notify_needs_a_recipient" }],
        },
      },
    },
  });
  renderAt("/kiosk/buttons/3?site=1");
  const form = await editor("Edit I need assistance");

  expect(
    within(row("Who's told", "Security")).getByText("Reaches nobody here now"),
  ).toBeDefined();
  await user.click(
    within(region("Who's told")).getByRole("button", {
      name: "Remove Security",
    }),
  );
  await user.click(within(form).getByRole("button", { name: "Save" }));
  expect(
    await within(region("Who's told")).findByText(
      "A notify button needs at least one person to tell.",
    ),
  ).toBeDefined();
});

test("edits a delivery button's couriers and directions", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin, { "PUT /api/buttons/5": ok(deliveries) });
  renderAt("/kiosk/buttons/5?site=1");
  const form = await editor("Edit Deliveries");

  expect(
    within(row("Who's told", "Ana Example")).getByText("Person"),
  ).toBeDefined();
  await user.click(within(form).getByRole("button", { name: "Add courier" }));
  const added = screen.getByRole("listitem", {
    name: "Courier 2: New courier",
  });
  await user.type(
    within(added).getByRole("textbox", { name: "Courier name" }),
    "Bike Couriers",
  );
  const bikes = screen.getByRole("listitem", {
    name: "Courier 2: Bike Couriers",
  });
  await choose(user, "Deliveries go to", "The person the driver picks", bikes);
  await user.click(
    within(bikes).getByRole("button", { name: "Move Bike Couriers up" }),
  );
  await user.click(
    within(
      screen.getByRole("listitem", { name: "Courier 2: Speedy Parcels" }),
    ).getByRole("checkbox", { name: "Drivers can pick it" }),
  );
  // The person the driver picks needs asking who, and who they can pick.
  expect(
    within(form).queryByRole("button", { name: /^Drivers can pick/ }),
  ).toBeNull();
  await user.click(within(form).getByRole("button", { name: "Add question" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Person or department" }),
  );
  expect(chosenIn("Drivers can pick", form)).toBe("People");
  await user.type(
    within(form).getByRole("textbox", { name: "Directions for drivers" }),
    "Leave parcels at the loading dock.",
  );
  await user.click(within(form).getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(asked.some((a) => a.startsWith("PUT /api/buttons/5 "))).toBe(true);
  });
  const body = sent(asked, "PUT /api/buttons/5");
  expect(body.couriers).toEqual([
    {
      name: "Bike Couriers",
      routing: "RECIPIENT",
      isActive: true,
      logoImageId: null,
    },
    {
      id: 51,
      name: "Speedy Parcels",
      routing: "DISPATCH",
      isActive: false,
      logoImageId: null,
    },
  ]);
  expect(body.deliveryDirections).toBe("Leave parcels at the loading dock.");
  expect(body.hostScope).toBe("PEOPLE");
  expect(body.fields.map((f) => f.type)).toEqual(["COURIER", "HOST"]);
  expect(body.recipients).toEqual([
    { kind: "PERSON", personId: 21, role: "RECIPIENT" },
  ]);
});

// A file chosen for upload: its bytes don't matter to the fake API.
const pngFile = (name: string) =>
  new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], name, {
    type: "image/png",
  });

test("uploads a courier's logo, which is saved with the button", async () => {
  // The file picker offers only the types taken; a file dropped on it, or
  // chosen as "All files", can be anything.
  const user = userEvent.setup({ applyAccept: false });
  const asked = signedInAs(admin, {
    "POST /api/images": {
      status: 201,
      body: {
        id: 81,
        kind: "COURIER_LOGO",
        url: "/api/images/81",
        width: 512,
        height: 128,
      },
    },
    "PUT /api/buttons/5": ok(deliveries),
  });
  renderAt("/kiosk/buttons/5?site=1");
  const form = await editor("Edit Deliveries");
  const speedy = screen.getByRole("listitem", {
    name: "Courier 1: Speedy Parcels",
  });

  // Not an image: refused here, without sending it.
  await user.upload(
    within(speedy).getByLabelText("Choose logo for Speedy Parcels"),
    new File(["GIF89a"], "speedy.gif", { type: "image/gif" }),
  );
  expect(
    await within(speedy).findByText("Choose a PNG, JPEG or WebP image."),
  ).toBeDefined();
  expect(asked.some((a) => a.startsWith("POST /api/images"))).toBe(false);

  await user.upload(
    within(speedy).getByLabelText("Choose logo for Speedy Parcels"),
    pngFile("speedy.png"),
  );
  const logo = await within(speedy).findByRole("img", {
    name: "logo for Speedy Parcels",
  });
  expect(logo.getAttribute("src")).toBe("/api/images/81");
  expect(
    within(speedy).queryByText("Choose a PNG, JPEG or WebP image."),
  ).toBeNull();
  const upload = sent(asked, "POST /api/images") as unknown as {
    kind: string;
    data: string;
  };
  expect(upload).toEqual({ kind: "COURIER_LOGO", data: "iVBORw0KGgo=" });
  expect(
    within(speedy).getByRole("button", {
      name: "Replace logo for Speedy Parcels",
    }),
  ).toBeDefined();
  // The courier's tile in the preview carries it.
  await choose(user, "Screen", "Question 1: Which courier are you with?");
  expect(
    screen
      .getByRole("img", { name: /^The screen for question 1/ })
      .querySelector('img[src="/api/images/81"]'),
  ).not.toBeNull();

  await user.click(within(form).getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(asked.some((a) => a.startsWith("PUT /api/buttons/5 "))).toBe(true);
  });
  expect(sent(asked, "PUT /api/buttons/5").couriers).toEqual([
    {
      id: 51,
      name: "Speedy Parcels",
      routing: "DISPATCH",
      isActive: true,
      logoImageId: 81,
    },
  ]);
});

test("shows the API's refusal of an upload, and removes a logo", async () => {
  const user = userEvent.setup();
  const withLogo = {
    ...deliveries,
    couriers: [{ ...deliveries.couriers[0], logoImageId: 80 }],
  };
  const asked = signedInAs(admin, {
    "/api/buttons/5": ok(withLogo),
    "POST /api/images": {
      status: 400,
      body: {
        error: {
          code: "bad_request",
          message: "The image has too many pixels.",
          requestId: "req-1",
          details: [{ path: "data", rule: "image_too_many_pixels" }],
        },
      },
    },
    "PUT /api/buttons/5": ok(deliveries),
  });
  renderAt("/kiosk/buttons/5?site=1");
  const form = await editor("Edit Deliveries");
  const speedy = screen.getByRole("listitem", {
    name: "Courier 1: Speedy Parcels",
  });
  expect(
    within(speedy)
      .getByRole("img", { name: "logo for Speedy Parcels" })
      .getAttribute("src"),
  ).toBe("/api/images/80");

  await user.upload(
    within(speedy).getByLabelText("Choose logo for Speedy Parcels"),
    pngFile("huge.png"),
  );
  expect(
    await within(speedy).findByText("The image has too many pixels."),
  ).toBeDefined();
  // The logo it had stays.
  expect(
    within(speedy).getByRole("img", { name: "logo for Speedy Parcels" }),
  ).toBeDefined();

  await user.click(
    within(speedy).getByRole("button", {
      name: "Remove logo for Speedy Parcels",
    }),
  );
  expect(within(speedy).queryByRole("img")).toBeNull();
  await user.click(within(form).getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(asked.some((a) => a.startsWith("PUT /api/buttons/5 "))).toBe(true);
  });
  expect(
    sent(asked, "PUT /api/buttons/5").couriers.map((c) => c.logoImageId),
  ).toEqual([null]);
});

test("uploads a directions photo, shown on the directions screen", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin, {
    "POST /api/images": {
      status: 201,
      body: {
        id: 82,
        kind: "DIRECTIONS_PHOTO",
        url: "/api/images/82",
        width: 1600,
        height: 1200,
      },
    },
    "PUT /api/buttons/5": ok(deliveries),
  });
  renderAt("/kiosk/buttons/5?site=1");
  const form = await editor("Edit Deliveries");

  await user.upload(
    within(form).getByLabelText("Choose directions photo"),
    pngFile("dock.png"),
  );
  // Choosing one shows the directions screen, with it.
  const shown = await screen.findByRole("img", {
    name: /^The directions screen/,
  });
  expect(
    within(shown)
      .getByRole("img", { name: "A photo of where to go" })
      .getAttribute("src"),
  ).toBe("/api/images/82");
  expect(within(shown).getByText("Speedy Parcels")).toBeDefined();
  expect(within(shown).queryByText("The directions show here.")).toBeNull();
  expect(sent(asked, "POST /api/images")).toEqual({
    kind: "DIRECTIONS_PHOTO",
    data: "iVBORw0KGgo=",
  });

  await user.click(within(form).getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(asked.some((a) => a.startsWith("PUT /api/buttons/5 "))).toBe(true);
  });
  const body = sent(asked, "PUT /api/buttons/5");
  expect(body.directionsImageId).toBe(82);
  expect(body.deliveryDirections).toBeNull();
});

test("adds a delivery button with a courier to name", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin);
  renderAt("/kiosk/buttons?site=1");

  await user.click(await screen.findByRole("button", { name: "Add button" }));
  expect(
    (await screen.findAllByRole("menuitem")).map((item) =>
      item.textContent.trim(),
    ),
  ).toEqual(["Sign in", "Notify only", "Delivery"]);
  await user.click(screen.getByRole("menuitem", { name: "Delivery" }));

  const form = await editor("New button");
  expect(
    within(form).getByRole("heading", { name: "New delivery button" }),
  ).toBeDefined();
  expect(
    screen.getByRole("listitem", {
      name: "Question 1: Which courier are you with?",
    }),
  ).toBeDefined();
  expect(
    screen.getByRole("listitem", { name: "Courier 1: New courier" }),
  ).toBeDefined();
  await user.type(
    within(form).getByRole("textbox", { name: "Label on the kiosk" }),
    "Deliveries",
  );
  await user.click(within(form).getByRole("button", { name: "Add button" }));

  // The first blank gets its words; the rest are marked.
  expect(await within(form).findByText("Enter a description.")).toBeDefined();
  expect(
    within(
      screen.getByRole("listitem", { name: "Courier 1: New courier" }),
    ).getByText("This needs changing too."),
  ).toBeDefined();
  expect(asked.some((a) => a.startsWith("POST "))).toBe(false);
});
