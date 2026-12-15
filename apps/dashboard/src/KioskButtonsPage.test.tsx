import type { Me } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aButton, onKiosk } from "./test/buttons.js";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";
import { aSite, previewOf } from "./test/sites.js";

// Kiosk setup's buttons (brief 5, G1): the list in kiosk order, moved,
// turned off and on, and copied; the message above them; and the preview
// of the button screen. Invented organisation, sites and buttons.

const north = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const south = {
  id: 2,
  displayName: "Example South",
  timezone: "Australia/Sydney",
};
const admin: Me = {
  email: "alex.example@example.org",
  name: "Alex Example",
  isAdmin: true,
  hasSiteRole: false,
  personId: null,
  siteId: north.id,
  sites: [north, south],
};
const site = aSite();
const meetings = aButton({ id: 1, label: "Here for a meeting" });
const contractors = aButton({
  id: 2,
  label: "Contractor sign in",
  internalName: "Contractors",
  description: "Here to do work on site",
  iconPreset: "TOOLS",
  position: 1,
});
const help = aButton({
  id: 3,
  type: "NOTIFY",
  label: "I need assistance",
  internalName: "I need assistance",
  description: "Not sure who to see",
  iconPreset: "QUESTION",
  position: 2,
  isActive: false,
});
const signOut = aButton({
  id: 4,
  type: "SIGN_OUT",
  label: "Sign out",
  internalName: "Sign out",
  description: null,
  iconPreset: "SIGN_OUT",
  position: 3,
});
const buttons = [meetings, contractors, help, signOut];

const refusal = (
  status: number,
  code: string,
  message: string,
  path: string,
  rule: string,
): FakeAnswer => ({
  status,
  body: {
    error: { code, message, requestId: "req-1", details: [{ path, rule }] },
  },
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
    "/api/sites/1/buttons": ok({ buttons }),
    "/api/sites/1/kiosk-config": ok({
      ...previewOf(site),
      buttons: [meetings, contractors, signOut].map(onKiosk),
    }),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const list = () =>
  screen.findByRole("list", { name: "Buttons, in kiosk order" });
const row = (name: string) => screen.findByRole("listitem", { name });
const count = (asked: string[], call: string) =>
  asked.filter((a) => a === call).length;

test("lists the buttons in kiosk order, and previews the ones that are on", async () => {
  signedInAs(admin);
  renderAt("/kiosk/buttons");

  const shown = await list();
  await waitFor(() => {
    expect(window.location.search).toBe("?site=1");
  });
  expect(
    within(shown)
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-labelledby")),
  ).toEqual(["button-1", "button-2", "button-3", "button-4"]);
  const contractorRow = await row("Contractor sign in");
  expect(
    within(contractorRow).getByText("Sign in · Contractors"),
  ).toBeDefined();
  const helpRow = await row("I need assistance");
  expect(within(helpRow).getByText("Notify only")).toBeDefined();
  expect(within(helpRow).getByText("Off")).toBeDefined();
  expect(
    within(helpRow).getByRole("button", { name: "Turn on I need assistance" }),
  ).toBeDefined();
  expect(
    within(await row("Here for a meeting")).getByRole<HTMLButtonElement>(
      "button",
      { name: "Move Here for a meeting up" },
    ).disabled,
  ).toBe(true);
  expect(
    screen.getByRole("link", { name: "Buttons" }).getAttribute("aria-current"),
  ).toBe("page");

  const preview = await screen.findByRole("img", {
    name: "The button screen, in the light theme",
  });
  expect(within(preview).getByText("What brings you in today?")).toBeDefined();
  expect(
    within(preview)
      .getAllByRole("listitem")
      .map((tile) => tile.textContent),
  ).toEqual([
    "Here for a meetingFind the person you're seeing",
    "Contractor sign inHere to do work on site",
    "Sign out",
  ]);
});

test("moves a button up, saving the whole order and fetching it all again", async () => {
  const asked = signedInAs(admin, {
    "PUT /api/sites/1/buttons/order": ok({ buttons }),
  });
  renderAt("/kiosk/buttons?site=1");
  const user = userEvent.setup();
  await list();
  const before = {
    buttons: count(asked, "/api/sites/1/buttons"),
    preview: count(asked, "/api/sites/1/kiosk-config"),
    site: count(asked, "/api/sites/1"),
  };

  await user.click(
    within(await row("Contractor sign in")).getByRole("button", {
      name: "Move Contractor sign in up",
    }),
  );
  expect(asked).toContain(
    'PUT /api/sites/1/buttons/order {"buttonIds":[2,1,3,4]}',
  );
  await waitFor(() => {
    expect({
      buttons: count(asked, "/api/sites/1/buttons"),
      preview: count(asked, "/api/sites/1/kiosk-config"),
      site: count(asked, "/api/sites/1"),
    }).toEqual({
      buttons: before.buttons + 1,
      preview: before.preview + 1,
      site: before.site + 1,
    });
  });
});

test("turns a button off and on, showing a refusal", async () => {
  const asked = signedInAs(admin, {
    "POST /api/buttons/3/reactivate": ok({ ...help, isActive: true }),
    "POST /api/buttons/4/deactivate": refusal(
      409,
      "conflict",
      "Visitors need a way to sign out. Show the sign-out button on the home screen first.",
      "",
      "needs_a_way_to_sign_out",
    ),
  });
  renderAt("/kiosk/buttons?site=1");
  const user = userEvent.setup();

  await user.click(
    within(await row("I need assistance")).getByRole("button", {
      name: "Turn on I need assistance",
    }),
  );
  expect(asked).toContain("POST /api/buttons/3/reactivate");

  await user.click(
    within(await row("Sign out")).getByRole("button", {
      name: "Turn off Sign out",
    }),
  );
  expect(asked).toContain("POST /api/buttons/4/deactivate");
  expect(
    await screen.findByText(
      "Visitors need a way to sign out. Show the sign-out button on the home screen first.",
    ),
  ).toBeDefined();
});

test("copies a button to another site, saying what that means there", async () => {
  const asked = signedInAs(admin, {
    "POST /api/buttons/2/copy": {
      status: 201,
      body: { ...contractors, id: 9, siteId: 2 },
    },
  });
  renderAt("/kiosk/buttons?site=1");
  const user = userEvent.setup();

  await user.click(
    within(await row("Contractor sign in")).getByRole("button", {
      name: "Copy Contractor sign in",
    }),
  );
  const copying = await screen.findByRole("dialog", {
    name: 'Copy "Contractor sign in"',
  });
  expect(
    within(copying).getByRole("button", { name: /Copy to/ }).textContent,
  ).toContain("Example South");
  await user.click(within(copying).getByRole("button", { name: "Copy" }));

  expect(asked).toContain('POST /api/buttons/2/copy {"siteId":2}');
  expect(
    await screen.findByText(
      '"Contractor sign in" is copied to Example South, at the end of its list. Its departments and job titles mean the ones at Example South: check who it tells there before publishing that site.',
    ),
  ).toBeDefined();
});

test("the message above the buttons saves when you leave it", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/sites/1": ok(
      aSite({
        buttonScreenText: "How can we help?",
        hasUnpublishedChanges: true,
      }),
    ),
  });
  renderAt("/kiosk/buttons?site=1");
  const user = userEvent.setup();
  const message = await screen.findByRole("textbox", {
    name: "Message above the buttons",
  });

  await user.clear(message);
  await user.type(message, "How can we help?");
  expect(
    within(
      await screen.findByRole("img", { name: /^The button screen/ }),
    ).getByText("How can we help?"),
  ).toBeDefined();
  await user.tab();
  expect(asked).toContain(
    'PATCH /api/sites/1 {"buttonScreenText":"How can we help?"}',
  );
  expect(await screen.findByText("Unpublished changes")).toBeDefined();
});

test("a site with no buttons says what they're for", async () => {
  signedInAs(admin, { "/api/sites/1/buttons": ok({ buttons: [] }) });
  renderAt("/kiosk/buttons?site=1");

  expect(await screen.findByText("No buttons yet")).toBeDefined();
});
