import type { Me, VisitList, VisitSummary } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type FakeAnswer,
  chosenIn,
  choose,
  fakeApi,
  menuButton,
  ok,
  optionsIn,
  renderAt,
} from "./test/render.js";
import { aVisit } from "./test/visits.js";

// The Visits page (brief 5, C1). Invented organisation, people, sites and
// visitors.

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
const staff: Me = {
  email: "sam.example@example.org",
  name: "Sam Example",
  isAdmin: false,
  hasSiteRole: false,
  personId: 7,
  siteId: north.id,
  sites: [north, south],
};
// Only admins pick a site (Luke, 15 Dec).
const admin: Me = { ...staff, isAdmin: true };

// 10 am on Monday 14 December 2026 in Brisbane. Only Date is faked, so
// the page's own timers and the user's typing run as usual.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const waiting = aVisit({
  visitorName: "Alex Sample",
  visitorCompany: "Example Pty Ltd",
  hostName: "Hal Example",
  // 9:05 am.
  signedInAt: "2026-12-13T23:05:00Z",
  // 5 pm.
  expectedOutAt: "2026-12-14T07:00:00Z",
});
const claimed = aVisit({
  visitorName: "Riley Example",
  visitorCompany: "Coastal Example",
  buttonLabel: "Contractor",
  hostName: "Maintenance",
  claimedByName: "Dana Host",
  signedInAt: "2026-12-13T22:42:00Z",
  hasPhoto: true,
});
const overnight = aVisit({
  visitorName: "Jordan Overnight",
  visitorCompany: null,
  hostName: null,
  anyoneTold: false,
  // Friday 2:10 pm.
  signedInAt: "2026-12-11T04:10:00Z",
  expectedOutAt: null,
});
const gone = aVisit({
  visitorName: "Casey Gone",
  status: "SIGNED_OUT",
  signedInAt: "2026-12-13T22:00:00Z",
  signedOutAt: "2026-12-13T22:55:00Z",
  signOutMethod: "HOST_LINK",
  claimedByName: "Hal Example",
});
const delivery = aVisit({
  visitorName: "",
  visitorCompany: null,
  buttonType: "DELIVERY",
  buttonLabel: "Delivery",
  hostName: null,
  courierName: "Example Couriers",
  status: "DELIVERED",
  signedInAt: "2026-12-13T22:15:00Z",
  expectedOutAt: null,
});
const TODAY = [waiting, claimed, gone, delivery, overnight];

const listOf = (
  visits: VisitSummary[],
  date = "2026-12-14",
  site = north,
): VisitList => ({ site, date, visits });

function signedInAs(me: Me, answers: Record<string, FakeAnswer>) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    ...answers,
  });
}

const today = (visits = TODAY) => ({
  "/api/visits?siteId=1&date=2026-12-14": ok(listOf(visits)),
});

const table = () => screen.findByRole("table", { name: /visits?$/ });
// Each row's cells' text, after the header row.
async function rows() {
  return within(await table())
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      [...row.querySelectorAll("th, td")].map((cell) =>
        cell.textContent.trim(),
      ),
    );
}
// A count by its label.
const count = (label: string) =>
  screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;
// A day in the date picker's calendar, by its date ("11 December 2026").
const dayButton = (calendar: HTMLElement, day: string) =>
  within(calendar).getByRole("button", { name: (name) => name.includes(day) });
const visitorsShown = async () => (await rows()).map((cells) => cells[0]);

test("lists the site's visits today, in its zone, saying so", async () => {
  const asked = signedInAs(staff, today());
  renderAt("/visits");

  expect(await screen.findByRole("heading", { name: "Visits" })).toBeDefined();
  expect(
    await screen.findByText(
      "Monday 14 December 2026 · times in Brisbane time (AEST)",
    ),
  ).toBeDefined();
  expect(await rows()).toEqual([
    [
      "Alex SampleExample Pty Ltd",
      "Here for a meeting",
      "Hal ExampleNot claimed yet",
      "Waiting for a host",
      "9:05 am",
      "by 5:00 pm",
    ],
    [
      "Riley ExampleCoastal Example",
      "Contractor",
      "MaintenanceClaimed by Dana Host",
      "On site",
      "8:42 am",
      "by 5:00 pm",
    ],
    [
      "Casey GoneExample Pty Ltd",
      "Here for a meeting",
      "Hal ExampleClaimed by Hal Example",
      "Signed out",
      "8:00 am",
      "8:55 am",
    ],
    ["Example Couriers", "Delivery", "—", "Delivered", "8:15 am", ""],
    // Still here from Friday: the day shows.
    [
      "Jordan Overnight",
      "Here for a meeting",
      "—",
      "On site",
      "11 Dec 2026, 2:10 pm",
      "",
    ],
  ]);
  expect(asked).toContain("/api/visits?siteId=1&date=2026-12-14");
  // The address names the site, so a link to it opens the same list.
  expect(new URLSearchParams(window.location.search).get("site")).toBe("1");
});

test("counts the day as the table lists it", async () => {
  signedInAs(staff, today());
  renderAt("/visits");

  await screen.findByText("On site now");
  expect(count("On site now")).toBe("3");
  expect(count("Signed in today")).toBe("3");
  expect(count("Waiting for a host")).toBe("1");
  expect(count("Deliveries today")).toBe("1");
  expect(
    await screen.findByRole("heading", { name: "5 visits" }),
  ).toBeDefined();
});

test("shows the visitor's photo when there is one", async () => {
  signedInAs(staff, today());
  renderAt("/visits");

  await table();
  const photos = document.querySelectorAll("img");
  expect([...photos].map((img) => img.getAttribute("src"))).toEqual([
    `/api/visits/${String(claimed.id)}/photo`,
  ]);
});

test("shows what a visitor typed as text, never as markup or a link", async () => {
  signedInAs(
    staff,
    today([
      aVisit({
        visitorName: "<b>Alex</b> Sample",
        visitorCompany: "https://example.com",
      }),
    ]),
  );
  renderAt("/visits");

  expect(await visitorsShown()).toEqual([
    "<b>Alex</b> Samplehttps://example.com",
  ]);
  const shown = await table();
  expect(shown.querySelector("b")).toBeNull();
  // The only link is ours, to the visit's details: the address typed
  // isn't made one.
  await waitFor(() => {
    expect(
      within(shown)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([expect.stringMatching(/^\/visits\/\d+\?site=1$/)]);
  });
});

test("shows those on site or those gone", async () => {
  signedInAs(staff, today());
  renderAt("/visits");
  const user = userEvent.setup();
  await table();

  await user.click(screen.getByRole("button", { name: "On site" }));
  expect(await visitorsShown()).toEqual([
    "Alex SampleExample Pty Ltd",
    "Riley ExampleCoastal Example",
    "Jordan Overnight",
  ]);
  await user.click(screen.getByRole("button", { name: "Signed out" }));
  expect(await visitorsShown()).toEqual([
    "Casey GoneExample Pty Ltd",
    "Example Couriers",
  ]);
  await user.click(screen.getByRole("button", { name: "All" }));
  expect(await visitorsShown()).toHaveLength(5);
});

test("shows one type, from those the day has", async () => {
  signedInAs(staff, today());
  renderAt("/visits");
  const user = userEvent.setup();
  await table();

  expect(chosenIn("Type")).toBe("All types");
  expect(await optionsIn(user, "Type")).toEqual([
    "All types",
    "Contractor",
    "Delivery",
    "Here for a meeting",
  ]);
  await choose(user, "Type", "Contractor");
  expect(chosenIn("Type")).toBe("Contractor");
  expect(await visitorsShown()).toEqual(["Riley ExampleCoastal Example"]);
  expect(screen.getByRole("heading", { name: "1 visit" })).toBeDefined();
});

test("searches the day shown, and says when nothing matches", async () => {
  signedInAs(staff, today());
  renderAt("/visits");
  const user = userEvent.setup();
  await table();

  const search = screen.getByRole("searchbox", { name: "Search this day" });
  await user.type(search, "dana");
  expect(await visitorsShown()).toEqual(["Riley ExampleCoastal Example"]);
  await user.type(search, " nobody");
  expect(await screen.findByText("No visits match")).toBeDefined();
  // The counts are still the day's.
  expect(count("On site now")).toBe("3");
});

test("opens another day, in the address, and counts it as that day", async () => {
  const asked = signedInAs(staff, {
    ...today(),
    "/api/visits?siteId=1&date=2026-12-11": ok(
      listOf([overnight], "2026-12-11"),
    ),
  });
  renderAt("/visits");
  const user = userEvent.setup();
  await table();

  expect(chosenIn("Date")).toBe("Mon, 14 Dec 2026");
  await user.click(menuButton("Date"));
  const calendar = await screen.findByRole("dialog", { name: "Date" });
  // Weeks start on Monday, and no day after today can be picked.
  // (The weekdays' header is hidden from screen readers, as each day's
  // button names its weekday.)
  expect(calendar.querySelector("th")?.getAttribute("aria-label")).toBe(
    "Monday",
  );
  expect(dayButton(calendar, "15 December 2026").hasAttribute("disabled")).toBe(
    true,
  );
  await user.click(dayButton(calendar, "11 December 2026"));

  expect(await screen.findByText("Still on site")).toBeDefined();
  expect(
    screen.getByText("Friday 11 December 2026 · times in Brisbane time (AEST)"),
  ).toBeDefined();
  expect(await visitorsShown()).toEqual(["Jordan Overnight"]);
  // Signed in that day, at a time of that day.
  expect((await rows())[0]?.[4]).toBe("2:10 pm");
  expect(asked).toContain("/api/visits?siteId=1&date=2026-12-11");
  const address = new URLSearchParams(window.location.search);
  expect(address.get("date")).toBe("2026-12-11");
  expect(address.get("site")).toBe("1");
});

test("opens the site and day its address names", async () => {
  signedInAs(admin, {
    "/api/visits?siteId=2&date=2026-12-10": ok(
      listOf([aVisit({ siteId: 2 })], "2026-12-10", south),
    ),
  });
  renderAt("/visits?site=2&date=2026-12-10");

  expect(
    await screen.findByText(
      "Thursday 10 December 2026 · times in Sydney time (AEDT)",
    ),
  ).toBeDefined();
  expect(await visitorsShown()).toHaveLength(1);
  // The picker follows, and remembers it.
  expect(chosenIn("Site", screen.getByRole("banner"))).toBe("Example South");
  expect(window.localStorage.getItem("nextreception.site")).toBe("2");
});

test("picking another site lists its visits, and the address follows", async () => {
  const asked = signedInAs(admin, {
    ...today(),
    "/api/visits?siteId=2&date=2026-12-14": ok(
      listOf(
        [aVisit({ siteId: 2, visitorName: "Morgan South" })],
        "2026-12-14",
        south,
      ),
    ),
  });
  renderAt("/visits");
  const user = userEvent.setup();
  await table();

  await choose(user, "Site", "Example South", screen.getByRole("banner"));
  await waitFor(async () => {
    expect(await visitorsShown()).toEqual(["Morgan SouthExample Pty Ltd"]);
  });
  expect(asked).toContain("/api/visits?siteId=2&date=2026-12-14");
  expect(new URLSearchParams(window.location.search).get("site")).toBe("2");
});

test("a day still to come opens today instead", async () => {
  signedInAs(staff, today());
  renderAt("/visits?site=1&date=2026-12-25");

  expect(
    await screen.findByText(
      "Monday 14 December 2026 · times in Brisbane time (AEST)",
    ),
  ).toBeDefined();
  expect(await visitorsShown()).toHaveLength(5);
});

test("says when the day has no visits", async () => {
  signedInAs(staff, today([]));
  renderAt("/visits");

  expect(await screen.findByText("No visits yet today")).toBeDefined();
  expect(screen.queryByRole("table")).toBeNull();
});

test("says when there are no sites yet", async () => {
  const asked = signedInAs({ ...staff, sites: [], siteId: null }, {});
  renderAt("/visits");

  expect(await screen.findByText("No sites yet")).toBeDefined();
  expect(asked.some((path) => path.startsWith("/api/visits"))).toBe(false);
});

test("says when the visits couldn't be fetched", async () => {
  signedInAs(staff, {
    "/api/visits?siteId=1&date=2026-12-14": { status: 502 },
  });
  renderAt("/visits");

  expect(await screen.findByText("We couldn't reach the server")).toBeDefined();
  expect(screen.queryByRole("table")).toBeNull();
});
