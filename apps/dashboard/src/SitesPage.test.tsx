import type { Me, SiteList, SiteLocation } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";
import { aSite } from "./test/sites.js";

// The Sites page: every site with its HRT location, and an admin adding
// one for a location that has none. Invented organisation, sites and
// locations.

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

const location = (
  id: number,
  name: string,
  fields: Partial<SiteLocation> = {},
): SiteLocation => ({
  id,
  name,
  state: "QLD",
  timezone: "Australia/Brisbane",
  isActive: true,
  ...fields,
});
const listed: SiteList = {
  sites: [
    {
      id: 1,
      displayName: "Example North",
      timezone: "Australia/Brisbane",
      location: location(10, "North"),
    },
    {
      id: 2,
      displayName: "Old depot",
      timezone: "Australia/Perth",
      location: location(11, "Depot", { state: "WA", isActive: false }),
    },
  ],
  locationsWithoutSite: [
    location(12, "South", { state: "NSW", timezone: "Australia/Sydney" }),
    location(13, "East"),
  ],
};

function signedInAs(me: Me, answers: Record<string, FakeAnswer> = {}) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/sites": ok(listed),
    ...answers,
  });
}

const rowOf = (name: string) => {
  const row = screen.getByRole("rowheader", { name }).closest("tr");
  if (row === null) throw new Error(`No row for ${name}`);
  return row;
};

test("lists every site with its HRT location and time zone", async () => {
  signedInAs(admin);
  renderAt("/sites");

  expect(await screen.findByRole("heading", { name: "2 sites" })).toBeDefined();
  const northRow = rowOf("Example North");
  expect(within(northRow).getByText("North, QLD")).toBeDefined();
  expect(
    within(northRow)
      .getByRole("link", { name: "Example North" })
      .getAttribute("href"),
  ).toBe("/kiosk?site=1");
  expect(within(northRow).getByText(/^Brisbane \(/)).toBeDefined();
  // A location HRT no longer lists keeps its site, marked.
  expect(
    within(rowOf("Old depot")).getByText("No longer in HRT"),
  ).toBeDefined();
});

test("adds a site for a location without one, then opens its settings", async () => {
  const south = aSite({
    id: 3,
    displayName: "South",
    timezone: "Australia/Sydney",
    location: listed.locationsWithoutSite[0],
    publishedAt: null,
    publishedBy: null,
    hasUnpublishedChanges: true,
  });
  // The frame's sites, fetched again, have it.
  const asked = signedInAs(
    {
      ...admin,
      sites: [
        north,
        { id: 3, displayName: "South", timezone: "Australia/Sydney" },
      ],
    },
    { "POST /api/sites": { status: 201, body: south } },
  );
  renderAt("/sites");
  const user = userEvent.setup();

  await user.click(await screen.findByRole("button", { name: "Add a site" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a site" });
  // Only the locations without a site, and nothing until one is picked.
  expect(
    within(dialog)
      .getAllByRole<HTMLInputElement>("radio")
      .map((radio) => radio.labels?.[0]?.textContent),
  ).toEqual(["South, NSW", "East, QLD"]);
  const add = within(dialog).getByRole<HTMLButtonElement>("button", {
    name: "Add site",
  });
  expect(add.disabled).toBe(true);

  await user.click(within(dialog).getByRole("radio", { name: "South, NSW" }));
  await user.click(add);

  expect(asked).toContain('POST /api/sites {"locationId":12}');
  await waitFor(() => {
    expect(window.location.pathname + window.location.search).toBe(
      "/kiosk/settings?site=3",
    );
  });
  const added = asked.indexOf('POST /api/sites {"locationId":12}');
  expect(asked.slice(added)).toContain("/api/me");
});

test("shows the API's refusal of a new site", async () => {
  signedInAs(admin, {
    "POST /api/sites": {
      status: 409,
      body: {
        error: {
          code: "conflict",
          message: "That location already has a site.",
          requestId: "r1",
        },
      },
    },
  });
  renderAt("/sites");
  const user = userEvent.setup();

  await user.click(await screen.findByRole("button", { name: "Add a site" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a site" });
  await user.click(within(dialog).getByRole("radio", { name: "East, QLD" }));
  await user.click(within(dialog).getByRole("button", { name: "Add site" }));

  expect(
    await within(dialog).findByText("That location already has a site."),
  ).toBeDefined();
  expect(window.location.pathname).toBe("/sites");
});

test("says when every HRT location has a site", async () => {
  signedInAs(admin, {
    "/api/sites": ok({ ...listed, locationsWithoutSite: [] }),
  });
  renderAt("/sites");
  const user = userEvent.setup();

  await user.click(await screen.findByRole("button", { name: "Add a site" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a site" });
  expect(
    within(dialog).getByText(/Every active HRT location has a site\./),
  ).toBeDefined();
  expect(within(dialog).queryByRole("button", { name: "Add site" })).toBeNull();
});

test("isn't for anyone but admins", async () => {
  signedInAs({ ...admin, isAdmin: false });
  renderAt("/sites");

  expect(
    await screen.findByRole("heading", { name: "You can't use this page" }),
  ).toBeDefined();
});
