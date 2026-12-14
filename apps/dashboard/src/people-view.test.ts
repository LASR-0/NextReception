import { describe, expect, test } from "vitest";
import {
  NO_PEOPLE_FILTERS,
  comingAway,
  departmentsOf,
  filterPeople,
  statusOf,
} from "./people-view.js";
import { aPerson, awayFor } from "./test/people.js";
import { formatShortDate } from "./times.js";

// The People page's statuses and filters (brief 5, D2). Invented people.

const TODAY = "2026-12-14";

describe("statusOf", () => {
  test("says why someone can't be told now, or that they can", () => {
    expect(statusOf(aPerson())).toEqual({
      label: "Available",
      variant: "success",
    });
    expect(
      statusOf(
        aPerson({
          unavailable: "AWAY",
          away: awayFor("2026-12-14", "2026-12-18"),
        }),
      ),
    ).toEqual({ label: "Away until Fri 18 Dec", variant: "attention" });
    expect(statusOf(aPerson({ unavailable: "NO_EMAIL" }))).toEqual({
      label: "No email address",
      variant: "danger",
    });
    expect(
      statusOf(aPerson({ isActive: false, unavailable: "INACTIVE" })),
    ).toEqual({ label: "No longer active", variant: "secondary" });
  });
});

test("comingAway names an away period still to come, and nothing else", () => {
  expect(
    comingAway(aPerson({ away: awayFor("2026-12-21", "2026-12-23") }), TODAY),
  ).toBe("Away from Mon 21 Dec");
  expect(
    comingAway(aPerson({ away: awayFor(TODAY, "2026-12-23") }), TODAY),
  ).toBeNull();
  expect(comingAway(aPerson(), TODAY)).toBeNull();
});

test("formatShortDate writes a day short, without a comma", () => {
  expect(formatShortDate("2026-12-14")).toBe("Mon 14 Dec");
});

describe("filterPeople", () => {
  const sam = aPerson({ name: "Sam Example", departmentName: "Workshop" });
  const zoe = aPerson({
    name: "Zoë Sample",
    email: "zoe.override@example.net",
    departmentName: "Finance",
    unavailable: "AWAY",
    away: awayFor(TODAY, TODAY),
  });
  const ned = aPerson({
    name: "Ned Example",
    email: "ned",
    unavailable: "NO_EMAIL",
  });
  const old = aPerson({
    name: "Old Example",
    isActive: false,
    unavailable: "INACTIVE",
  });
  const everyone = [sam, zoe, ned, old];
  const names = (filters: Partial<typeof NO_PEOPLE_FILTERS>) =>
    filterPeople(everyone, { ...NO_PEOPLE_FILTERS, ...filters }).map(
      (p) => p.name,
    );

  test("shows active people at first", () => {
    expect(names({})).toEqual(["Sam Example", "Zoë Sample", "Ned Example"]);
  });

  test("by status", () => {
    expect(names({ showing: "away" })).toEqual(["Zoë Sample"]);
    expect(names({ showing: "cant-be-told" })).toEqual([
      "Zoë Sample",
      "Ned Example",
    ]);
    expect(names({ showing: "inactive" })).toEqual(["Old Example"]);
    expect(names({ showing: "everyone" })).toHaveLength(4);
  });

  test("by department, and by words in the name or email, ignoring case and accents", () => {
    expect(names({ department: "Finance" })).toEqual(["Zoë Sample"]);
    expect(names({ search: "zoe" })).toEqual(["Zoë Sample"]);
    expect(names({ search: "OVERRIDE sample" })).toEqual(["Zoë Sample"]);
    expect(names({ search: "example ned" })).toEqual(["Ned Example"]);
  });
});

test("departmentsOf lists each department once, by name", () => {
  expect(
    departmentsOf([
      aPerson({ departmentName: "Workshop" }),
      aPerson({ departmentName: "Finance" }),
      aPerson({ departmentName: "Workshop" }),
    ]),
  ).toEqual(["Finance", "Workshop"]);
});
