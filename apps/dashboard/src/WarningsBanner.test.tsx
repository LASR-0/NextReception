import type { Me } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";
import { aSite, previewOf } from "./test/sites.js";
import { noWarnings, someWarnings } from "./test/warnings.js";

// The admins' routing warnings banner (brief 5, I1): above every page
// when a button or department could reach nobody, or a backup chain
// loops; Show them lists each with a link to where it's fixed. Invented
// organisation, site and people.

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
const site = aSite({ hasUnpublishedChanges: true });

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
    "/api/routing-warnings": ok(someWarnings()),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const banner = () =>
  screen.findByText("Some visitors could reach nobody", {}, { timeout: 3000 });
const warningsAsked = (asked: string[]) =>
  asked.filter((a) => a === "/api/routing-warnings").length;

test("says so above the page, and lists each with where it's fixed", async () => {
  signedInAs(admin);
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();

  await banner();
  expect(
    screen.getByText(
      "1 button and 1 department on the iPads reach nobody now. 1 backup chain goes round in a loop.",
    ),
  ).toBeDefined();

  // Primer's Banner renders its actions twice; CSS shows one.
  const [show] = screen.getAllByRole("button", { name: "Show them" });
  if (show === undefined) throw new Error("Show them");
  await user.click(show);
  const dialog = await screen.findByRole("dialog");

  const buttons = within(dialog).getByRole("region", { name: "Buttons" });
  expect(
    within(buttons)
      .getByRole("link", { name: "Here for a meeting" })
      .getAttribute("href"),
  ).toBe("/kiosk/buttons/1?site=1");
  expect(
    within(buttons).getByText(
      "Nobody in its fallback group can be told now, so a visitor whose host can't be told reaches nobody.",
    ),
  ).toBeDefined();

  const departments = within(dialog).getByRole("region", {
    name: "Departments",
  });
  expect(
    within(departments)
      .getByRole("link", { name: "Facilities" })
      .getAttribute("href"),
  ).toBe("/kiosk/departments?site=1");

  const loops = within(dialog).getByRole("region", { name: "Backup loops" });
  expect(loops.textContent).toContain(
    "Lou Example → Kim Example → Lou Example",
  );
  expect(
    within(loops)
      .getAllByRole("link", { name: "Lou Example" })[0]
      ?.getAttribute("href"),
  ).toBe("/people/51?site=1");

  // Someone at a location with no site is named, not linked.
  const deadEnds = within(dialog).getByRole("region", {
    name: "Nobody to pass to",
  });
  expect(
    within(deadEnds).getByRole("link", { name: "Ann Example" }),
  ).toBeDefined();
  expect(within(deadEnds).queryByRole("link", { name: "Ola Example" })).toBe(
    null,
  );
  expect(
    within(deadEnds).getByText("Example Yard: no email address"),
  ).toBeDefined();
});

test("people with nobody to pass to don't raise it alone", async () => {
  const asked = signedInAs(admin, {
    "/api/routing-warnings": ok({
      ...noWarnings,
      deadEnds: someWarnings().deadEnds,
    }),
  });
  renderAt("/kiosk/settings?site=1");
  await screen.findByRole("textbox", { name: "Site name" });
  await waitFor(() => {
    expect(warningsAsked(asked)).toBe(1);
  });
  expect(screen.queryByText("Some visitors could reach nobody")).toBeNull();
});

test("isn't asked for by anyone but an admin", async () => {
  const asked = signedInAs({ ...admin, isAdmin: false, personId: null });
  renderAt("/kiosk/settings?site=1");
  expect(await screen.findByText("You can't use this page")).toBeDefined();
  expect(warningsAsked(asked)).toBe(0);
  expect(screen.queryByText("Some visitors could reach nobody")).toBeNull();
});

test("is fetched again on another page, and after publishing", async () => {
  const asked = signedInAs(admin, {
    "POST /api/sites/1/publish": ok(aSite()),
  });
  renderAt("/kiosk/settings?site=1");
  const user = userEvent.setup();
  await banner();
  expect(warningsAsked(asked)).toBe(1);

  await user.click(screen.getByRole("link", { name: "Home screen" }));
  await waitFor(() => {
    expect(warningsAsked(asked)).toBe(2);
  });

  await user.click(screen.getByRole("button", { name: "Publish to kiosk" }));
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Publish",
    }),
  );
  await waitFor(() => {
    expect(warningsAsked(asked)).toBe(3);
  });
});
