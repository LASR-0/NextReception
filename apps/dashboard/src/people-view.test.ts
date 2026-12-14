import { describe, expect, test } from "vitest";
import type { ChainStep, EmailChain } from "@nextreception/contract";
import {
  NO_PEOPLE_FILTERS,
  awayText,
  chainEnding,
  comingAway,
  departmentsOf,
  filterPeople,
  statusOf,
  whyPassed,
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

test("awayText says when someone is away, from today's point of view", () => {
  expect(awayText(awayFor(TODAY, "2026-12-18"), TODAY)).toBe(
    "Away until Fri 18 Dec",
  );
  expect(awayText(awayFor("2026-12-21", "2026-12-23"), TODAY)).toBe(
    "Away from Mon 21 Dec to Wed 23 Dec",
  );
  expect(awayText(awayFor("2026-12-21", "2026-12-21"), TODAY)).toBe(
    "Away on Mon 21 Dec",
  );
});

describe("a chain in words", () => {
  const step = (
    id: number,
    name: string,
    unavailable: ChainStep["unavailable"],
    awayUntil: string | null = null,
  ): ChainStep => ({
    person: {
      id,
      name,
      departmentName: "Workshop",
      locationName: "Example North",
      isActive: unavailable !== "INACTIVE",
    },
    unavailable,
    awayUntil,
  });

  test("whyPassed says why each was passed by", () => {
    expect(whyPassed(step(1, "Sam Example", "AWAY", "2026-12-18"))).toBe(
      "away until Fri 18 Dec",
    );
    expect(whyPassed(step(1, "Sam Example", "INACTIVE"))).toBe(
      "no longer active in HRT",
    );
    expect(whyPassed(step(1, "Sam Example", "NO_EMAIL"))).toBe(
      "no email address",
    );
    expect(whyPassed(step(1, "Sam Example", null))).toBeNull();
  });

  test("chainEnding explains a chain that reaches nobody, and nothing else", () => {
    const chain = (
      steps: ChainStep[],
      end: EmailChain["end"],
      loopsTo: number | null = null,
    ): EmailChain => ({ personId: 1, steps, end, loopsTo });
    expect(chainEnding(chain([step(1, "Sam Example", null)], "TOLD"))).toBe(
      null,
    );
    expect(
      chainEnding(
        chain(
          [step(1, "Sam Example", "AWAY"), step(2, "Bea Example", "AWAY")],
          "LOOP",
          1,
        ),
      ),
    ).toBe(
      "Nobody down this chain can be told now: Bea Example's backup is Sam Example, so it comes back round. A visitor's email goes to the button's fallback group instead.",
    );
    expect(
      chainEnding(chain([step(1, "Sam Example", "NO_EMAIL")], "RUNS_OUT")),
    ).toBe(
      "Nobody down this chain can be told now, and Sam Example has no backup. A visitor's email goes to the button's fallback group instead.",
    );
  });
});
