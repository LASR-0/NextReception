import type { Me } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aSite, previewOf } from "./test/sites.js";
import {
  type FakeAnswer,
  choose,
  chosenIn,
  fakeApi,
  ok,
  renderAt,
} from "./test/render.js";

// Kiosk setup's Site settings tab (brief 5, H2): the site's name, time
// zone, reception phone, returning-visitor days and times of day, each
// saved to the setup as it changes, and a link to the buttons (D116).
// Invented organisation, site and wording.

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
const site = aSite({ receptionPhone: "07 5550 1234" });

function signedInAs(me: Me, answers: Record<string, FakeAnswer> = {}) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/sites/1": ok(site),
    "/api/sites/1/kiosk-config": ok(previewOf(site)),
    ...answers,
  });
}

const refusal = (message: string, path: string, rule: string): FakeAnswer => ({
  status: 400,
  body: {
    error: {
      code: "bad_request",
      message,
      requestId: "req-1",
      details: [{ path, rule }],
    },
  },
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const textbox = (name: string) =>
  screen.findByRole<HTMLInputElement>("textbox", { name });
const patches = (asked: string[]) => asked.filter((a) => a.startsWith("PATCH"));

test("shows the site's settings, with a link to its buttons", async () => {
  signedInAs(admin);
  renderAt("/kiosk/settings?site=1");

  expect((await textbox("Site name")).value).toBe("Example North");
  expect(
    screen
      .getByRole("link", { name: "Site settings" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect((await textbox("Reception phone")).value).toBe("07 5550 1234");
  expect((await textbox("Remember visitors for")).value).toBe("30");
  expect(
    screen.getByRole("button", { name: "Time zone Australia/Brisbane (AEST)" }),
  ).toBeDefined();
  expect(
    screen.getByText(/From its location's state in HRT \(QLD\)\./),
  ).toBeDefined();
  expect(chosenIn("The working day ends at")).toBe("Not set");
  expect(chosenIn("Remind hosts at")).toBe("4:30 pm");
  expect(chosenIn("Sign everyone out at")).toBe("6:00 pm");

  const form = screen.getByRole("form", { name: "Site settings" });
  const buttons = within(form).getByRole("link", { name: "Buttons" });
  expect(buttons.getAttribute("href")).toBe("/kiosk/buttons?site=1");
});

test("a text saves when you leave it, trimmed, and empty is none", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/sites/1": ok(
      aSite({ receptionPhone: null, hasUnpublishedChanges: true }),
    ),
  });
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  const phone = await textbox("Reception phone");

  await user.clear(phone);
  expect(patches(asked)).toEqual([]);
  await user.tab();
  expect(asked).toContain('PATCH /api/sites/1 {"receptionPhone":null}');
  expect(await screen.findByText("Unpublished changes")).toBeDefined();
});

test("a blank name and days out of range are found before sending", async () => {
  const asked = signedInAs(admin);
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();

  await user.clear(await textbox("Site name"));
  await user.tab();
  expect(await screen.findByText("The site needs a name.")).toBeDefined();

  const days = await textbox("Remember visitors for");
  await user.clear(days);
  await user.type(days, "400");
  await user.tab();
  expect(
    await screen.findByText("Enter a whole number from 1 to 365."),
  ).toBeDefined();
  expect(patches(asked)).toEqual([]);
});

test("the days save as a number", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/sites/1": ok(
      aSite({ returningVisitorDays: 90, hasUnpublishedChanges: true }),
    ),
  });
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  const days = await textbox("Remember visitors for");

  await user.clear(days);
  await user.type(days, " 90");
  await user.tab();
  expect(asked).toContain('PATCH /api/sites/1 {"returningVisitorDays":90}');
  await waitFor(() => {
    expect(days.value).toBe("90");
  });
});

test("a refused text stays as typed, saying why against it", async () => {
  signedInAs(admin, {
    "PATCH /api/sites/1": refusal(
      "A phone number has 6 to 15 digits, with spaces, brackets or dashes if you like, e.g. 07 1234 5678.",
      "receptionPhone",
      "phone_number",
    ),
  });
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  const phone = await textbox("Reception phone");

  await user.clear(phone);
  await user.type(phone, "call us");
  await user.tab();
  expect(
    await screen.findByText(
      "A phone number has 6 to 15 digits, with spaces, brackets or dashes if you like, e.g. 07 1234 5678.",
    ),
  ).toBeDefined();
  expect(phone.value).toBe("call us");
});

test("a time chosen saves at once, and Off is none", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/sites/1": ok(
      aSite({ signOutReminderAt: null, hasUnpublishedChanges: true }),
    ),
  });
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  await textbox("Site name");

  await choose(user, "Remind hosts at", "Off");
  expect(asked).toContain('PATCH /api/sites/1 {"signOutReminderAt":null}');
  expect(chosenIn("Remind hosts at")).toBe("Off");

  await choose(user, "Sign everyone out at", "7:15 pm");
  expect(asked).toContain('PATCH /api/sites/1 {"endOfDaySignOut":"19:15"}');
});

test("a time the API refuses goes back, saying why", async () => {
  signedInAs(admin, {
    "PATCH /api/sites/1": refusal(
      "A time of day is 24-hour HH:MM, like 09:00 or 17:30.",
      "workdayEndsAt",
      "time_of_day",
    ),
  });
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  await textbox("Site name");

  await choose(user, "The working day ends at", "5:00 pm");
  expect(
    await screen.findByText(
      "A time of day is 24-hour HH:MM, like 09:00 or 17:30.",
    ),
  ).toBeDefined();
  expect(chosenIn("The working day ends at")).toBe("Not set");
});

test("a time zone is found by typing, and saves when picked", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/sites/1": ok(
      aSite({ timezone: "Australia/Broken_Hill", hasUnpublishedChanges: true }),
    ),
  });
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  await textbox("Site name");

  await user.click(
    screen.getByRole("button", { name: "Time zone Australia/Brisbane (AEST)" }),
  );
  await user.type(
    await screen.findByRole("combobox", { name: "Find a time zone" }),
    "broken",
  );
  await user.click(
    await screen.findByRole("option", { name: /Australia\/Broken_Hill/ }),
  );
  expect(asked).toContain(
    'PATCH /api/sites/1 {"timezone":"Australia/Broken_Hill"}',
  );
  expect(
    await screen.findByText(
      /Set here: its location in HRT is in QLD, which is Australia\/Brisbane\./,
    ),
  ).toBeDefined();
});

test("a new name reaches the header's site", async () => {
  const answers: Record<string, FakeAnswer> = {
    "/api/me": ok(admin),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/sites/1": ok(site),
    "PATCH /api/sites/1": ok(
      aSite({
        displayName: "Example North Depot",
        hasUnpublishedChanges: true,
      }),
    ),
  };
  fakeApi(answers);
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  const name = await textbox("Site name");
  const header = screen.getByRole("banner");
  expect(within(header).getByText("Example North")).toBeDefined();

  answers["/api/me"] = ok({
    ...admin,
    sites: [{ ...north, displayName: "Example North Depot" }],
  });
  await user.clear(name);
  await user.type(name, "Example North Depot ");
  await user.tab();
  expect(await within(header).findByText("Example North Depot")).toBeDefined();
});
