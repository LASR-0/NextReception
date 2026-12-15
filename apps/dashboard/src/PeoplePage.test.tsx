import type { HrtSyncStatus, Me, SitePeople } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type FakeAnswer,
  chosenIn,
  choose,
  fakeApi,
  ok,
  renderAt,
} from "./test/render.js";
import { aPerson, awayFor } from "./test/people.js";

// The People page's list and sync (brief 5, D2). Invented organisation,
// people, departments and sites.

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

const TODAY = "2026-12-14";
const sam = aPerson({
  name: "Sam Example",
  email: "sam.example@example.org",
  departmentName: "Workshop",
  backupPersonId: 2,
  backupName: "Bea Example",
});
const bea = aPerson({
  name: "Bea Example",
  email: "bea.override@example.net",
  emailOverridden: true,
  departmentName: "Finance",
  unavailable: "AWAY",
  away: awayFor(TODAY, "2026-12-18"),
});
const dan = aPerson({
  name: "Dan Example",
  email: "dan.example@example.org",
  away: awayFor("2026-12-21", "2026-12-23"),
});
const old = aPerson({
  name: "Old Example",
  email: "old.example@example.org",
  isActive: false,
  unavailable: "INACTIVE",
});
const listed: SitePeople = {
  siteId: north.id,
  today: TODAY,
  people: [bea, dan, old, sam],
};
const synced: HrtSyncStatus = {
  running: false,
  runningSince: null,
  lastSucceededAt: "2026-12-13T23:00:00Z",
  lastRun: {
    at: "2026-12-13T23:00:00Z",
    succeeded: true,
    by: "system",
    summary: "4 people synced.",
  },
};

function signedInAs(me: Me, answers: Record<string, FakeAnswer> = {}) {
  const all: Record<string, FakeAnswer> = {
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/hrt-sync": ok(synced),
    "/api/sites/1/people": ok(listed),
    ...answers,
  };
  return { asked: fakeApi(all), answers: all };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

// The names in the table, in order.
async function namesShown() {
  const table = await screen.findByRole("table");
  return within(table)
    .getAllByRole("rowheader")
    .map((cell) => cell.firstElementChild?.firstElementChild?.textContent);
}
const rowOf = (name: string) => {
  const row = screen
    .getAllByRole("row")
    .find((r) => r.querySelector("th")?.textContent.startsWith(name));
  if (row === undefined) throw new Error(`No row for ${name}`);
  return row;
};
const cellsOf = (name: string) =>
  [...rowOf(name).querySelectorAll("th, td")].map((cell) =>
    cell.textContent.trim(),
  );

test("lists the site's active people by name, with their email, status and backup", async () => {
  signedInAs(admin);
  renderAt("/people");

  expect(await namesShown()).toEqual([
    "Bea Example",
    "Dan Example",
    "Sam Example",
  ]);
  expect(cellsOf("Sam Example")).toEqual([
    "Sam Examplesam.example@example.org",
    "Workshop",
    "Available",
    "Bea Example",
  ]);
  expect(cellsOf("Bea Example")).toEqual([
    "Bea Examplebea.override@example.net",
    "Finance",
    "Away until Fri 18 Dec",
    "None",
  ]);
  // An away period still to come.
  expect(cellsOf("Dan Example")[2]).toBe("AvailableAway from Mon 21 Dec");
  expect(screen.getByText("3 people")).toBeDefined();
  expect(
    screen.getByText(
      "Synced from HRT on 14 Dec 2026, 9:00 am · 3 active people at Example North",
    ),
  ).toBeDefined();
  // The address names the site.
  await waitFor(() => {
    expect(window.location.search).toBe("?site=1");
  });
});

test("filters by status, department and words in the name or email", async () => {
  signedInAs(admin);
  renderAt("/people?site=1");
  const user = userEvent.setup();
  await namesShown();

  await choose(user, "Status", "No longer active");
  expect(await namesShown()).toEqual(["Old Example"]);
  await choose(user, "Status", "Can't be told now");
  expect(await namesShown()).toEqual(["Bea Example"]);
  await choose(user, "Status", "Active");

  await choose(user, "Department", "Finance");
  expect(chosenIn("Department")).toBe("Finance");
  expect(await namesShown()).toEqual(["Bea Example"]);
  await choose(user, "Department", "All departments");

  await user.type(screen.getByRole("searchbox"), "override");
  expect(await namesShown()).toEqual(["Bea Example"]);
  await user.clear(screen.getByRole("searchbox"));
  await user.type(screen.getByRole("searchbox"), "nobody");
  expect(await screen.findByText("No one matches")).toBeDefined();
});

test("Sync now starts a sync, and lists the people again when it's done", async () => {
  const { asked, answers } = signedInAs(admin, {
    "POST /api/hrt-sync": {
      status: 202,
      body: { ...synced, running: true, runningSince: "2026-12-14T00:00:00Z" },
    },
  });
  renderAt("/people?site=1");
  const user = userEvent.setup();
  await namesShown();

  // The sync is running until the next check says it's done.
  answers["/api/hrt-sync"] = ok({
    ...synced,
    running: true,
    runningSince: "2026-12-14T00:00:00Z",
  });
  await user.click(screen.getByRole("button", { name: "Sync now" }));
  expect(asked).toContain("POST /api/hrt-sync");
  expect(
    await screen.findByText("Syncing from HRT…", { exact: false }),
  ).toBeDefined();
  answers["/api/hrt-sync"] = ok(synced);

  await waitFor(() => {
    expect(
      asked.filter((a) => a === "/api/sites/1/people").length,
    ).toBeGreaterThan(1);
  });
});

test("a sync that failed says why", async () => {
  signedInAs(admin, {
    "/api/hrt-sync": ok({
      ...synced,
      lastRun: {
        at: "2026-12-13T23:00:00Z",
        succeeded: false,
        by: "alex.example@example.org",
        summary: "HRT couldn't be reached.",
      },
    }),
  });
  renderAt("/people?site=1");

  expect(await screen.findByText("The last HRT sync failed")).toBeDefined();
  expect(
    screen.getByText(
      "HRT couldn't be reached. 14 Dec 2026, 9:00 am, started by alex.example@example.org.",
    ),
  ).toBeDefined();
});

test("a site with nobody, and an API out of reach, say so", async () => {
  signedInAs(admin, {
    "/api/sites/1/people": ok({ ...listed, people: [] }),
  });
  const first = renderAt("/people?site=1");
  expect(await screen.findByText("No one at this site")).toBeDefined();
  first.unmount();

  signedInAs(admin, { "/api/sites/1/people": { status: 500 } });
  renderAt("/people?site=1");
  expect(await screen.findByText("We couldn't reach the server")).toBeDefined();
});
