import type {
  Me,
  PersonSummary,
  SiteDepartment,
} from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aPerson } from "./test/people.js";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";
import { aSite, previewOf } from "./test/sites.js";
import { someWarnings } from "./test/warnings.js";

// Kiosk setup's departments (brief 5, H1): HRT's departments in their
// tree, with their managers here, on the kiosk or not and why, hidden and
// shown again. Invented organisation, site, people and departments.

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
  locationName = "Example North",
): PersonSummary => ({
  id,
  name,
  departmentName: "Facilities",
  locationName,
  isActive: true,
});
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
const facilities = department({
  id: 31,
  name: "Facilities",
  managers: [
    summary(23, "Cal Example"),
    summary(40, "Eve Example", "Example South"),
  ],
});
const valves = department({
  id: 33,
  name: "Valve repairs",
  parentId: 31,
  depth: 1,
  managers: [summary(21, "Ana Example")],
  hidden: true,
  onKiosk: false,
});
const finance = department({
  id: 32,
  name: "Finance",
  managers: [summary(40, "Eve Example", "Example South")],
  hasManagerAtSite: false,
  onKiosk: false,
});
const marketing = department({
  id: 34,
  name: "Marketing",
  hasHrtManager: false,
  hasManagerAtSite: false,
  onKiosk: false,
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
    "/api/sites/1/kiosk-config": ok(previewOf(site)),
    "/api/sites/1/departments": ok({
      departments: [facilities, valves, finance, marketing],
    }),
    "/api/sites/1/people": ok({
      siteId: 1,
      today: "2026-12-14",
      people: [
        aPerson({ id: 21, name: "Ana Example" }),
        aPerson({ id: 23, name: "Cal Example" }),
      ],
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

const rowOf = async (name: string) =>
  (await screen.findByRole("rowheader", { name })).closest("tr") ??
  document.body;
const toggle = (name: string) => screen.getByRole("button", { name });

test("lists the departments with their managers here, and why one is off", async () => {
  signedInAs(admin);
  renderAt("/kiosk/departments");

  expect(
    await screen.findByRole("table", {
      name: "1 of 4 departments on the kiosk",
    }),
  ).toBeDefined();
  await waitFor(() => {
    expect(window.location.search).toBe("?site=1");
  });
  expect(
    screen
      .getByRole("link", { name: "Departments" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(
    screen.getAllByRole("rowheader").map((cell) => cell.textContent.trim()),
  ).toEqual(["Facilities", "Valve repairs", "Finance", "Marketing"]);

  const facilitiesRow = await rowOf("Facilities");
  expect(within(facilitiesRow).getByText("Cal Example")).toBeDefined();
  expect(
    within(facilitiesRow).getByText("Elsewhere: Eve Example (Example South)"),
  ).toBeDefined();
  expect(toggle("Facilities").getAttribute("aria-pressed")).toBe("true");

  expect(
    within(await rowOf("Valve repairs")).getByText("Hidden here."),
  ).toBeDefined();
  expect(toggle("Valve repairs").getAttribute("aria-disabled")).toBe("false");

  const financeRow = await rowOf("Finance");
  expect(within(financeRow).getByText("None here")).toBeDefined();
  expect(
    within(financeRow).getByText(
      "Its managers in HRT are all based at other sites. Update it in HRT to show it here.",
    ),
  ).toBeDefined();
  expect(toggle("Finance").getAttribute("aria-disabled")).toBe("true");
  expect(
    within(await rowOf("Marketing")).getByText(
      "No manager in HRT, so no one would be told. Name one in HRT to show it.",
    ),
  ).toBeDefined();
  expect(toggle("Marketing").getAttribute("aria-disabled")).toBe("true");
});

test("hides a department and shows one again, saved to the setup", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin, {
    "POST /api/sites/1/departments/31/hide": ok({
      ...facilities,
      hidden: true,
      onKiosk: false,
    }),
    "POST /api/sites/1/departments/33/show": ok({
      ...valves,
      hidden: false,
      onKiosk: true,
    }),
  });
  renderAt("/kiosk/departments?site=1");
  await screen.findByRole("table", { name: "1 of 4 departments on the kiosk" });
  const sitesRead = () => asked.filter((a) => a === "/api/sites/1").length;
  const before = sitesRead();

  await user.click(toggle("Facilities"));
  expect(
    await within(await rowOf("Facilities")).findByText("Hidden here."),
  ).toBeDefined();
  await waitFor(() => {
    expect(toggle("Facilities").getAttribute("aria-pressed")).toBe("false");
  });
  expect(asked).toContain("POST /api/sites/1/departments/31/hide");
  // The publish state is read again: there's something to publish.
  await waitFor(() => {
    expect(sitesRead()).toBeGreaterThan(before);
  });

  await user.click(toggle("Valve repairs"));
  await waitFor(() => {
    expect(toggle("Valve repairs").getAttribute("aria-pressed")).toBe("true");
  });
  expect(asked).toContain("POST /api/sites/1/departments/33/show");
  expect(
    screen.getByRole("table", { name: "1 of 4 departments on the kiosk" }),
  ).toBeDefined();
});

test("says so when a change is refused", async () => {
  const user = userEvent.setup();
  signedInAs(admin, {
    "POST /api/sites/1/departments/31/hide": {
      status: 404,
      body: {
        error: {
          code: "not_found",
          message: "There's no active department with that id.",
          requestId: "req-1",
        },
      },
    },
  });
  renderAt("/kiosk/departments?site=1");
  await screen.findByRole("table", { name: "1 of 4 departments on the kiosk" });

  await user.click(toggle("Facilities"));
  expect(
    await screen.findByText("There's no active department with that id."),
  ).toBeDefined();
  expect(toggle("Facilities").getAttribute("aria-pressed")).toBe("true");
});

test("says when a department's managers here can't be told now", async () => {
  signedInAs(admin, { "/api/routing-warnings": ok(someWarnings()) });
  renderAt("/kiosk/departments?site=1");

  const row = await rowOf("Facilities");
  expect(
    await within(row).findByText(
      "On the iPads now, none of them can be told, even through their backups. Visitors who pick it go to the button's fallback group.",
    ),
  ).toBeDefined();
  expect(
    within(await rowOf("Valve repairs")).queryByText(/On the iPads now/),
  ).toBeNull();
});
