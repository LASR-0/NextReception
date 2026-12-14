import { expect, test } from "vitest";
import {
  NO_TIME,
  RETURNING_DAYS_PROBLEM,
  dayTimes,
  filterZones,
  returningDays,
  timeOfDayLabel,
  zoneChoices,
  zoneSource,
} from "./site-settings-view.js";
import { aSite } from "./test/sites.js";

// Site settings' workings (brief 5, H2). Invented sites.

test("a time of day reads as people say it", () => {
  expect(timeOfDayLabel("17:30")).toBe("5:30 pm");
  expect(timeOfDayLabel("00:00")).toBe("12:00 am");
  expect(timeOfDayLabel("12:15")).toBe("12:15 pm");
});

test("the times are every quarter hour, with one set between them", () => {
  const quarters = dayTimes(null);
  expect(quarters).toHaveLength(96);
  expect(quarters[0]).toEqual({ value: "00:00", label: "12:00 am" });
  expect(quarters.at(-1)).toEqual({ value: "23:45", label: "11:45 pm" });

  const values = dayTimes("17:20").map((option) => option.value);
  expect(values).toHaveLength(97);
  expect(
    values.slice(values.indexOf("17:15"), values.indexOf("17:15") + 3),
  ).toEqual(["17:15", "17:20", "17:30"]);
  expect(dayTimes("17:30")).toHaveLength(96);
});

test("a time that can be off starts with the way to have none", () => {
  const options = dayTimes(null, "Off");
  expect(options[0]).toEqual({ value: NO_TIME, label: "Off" });
  expect(options).toHaveLength(97);
});

test("the time zones include the site's and its location's, by name", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  const zones = zoneChoices(aSite(), now);
  const brisbane = zones.find((zone) => zone.id === "Australia/Brisbane");
  expect(brisbane).toEqual({
    id: "Australia/Brisbane",
    text: "Australia/Brisbane",
    description: "AEST",
  });
  const names = zones.map((zone) => zone.id);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en-AU")));
  expect(new Set(names).size).toBe(names.length);
});

test("finding a time zone ignores case, spaces and underscores", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  const zones = zoneChoices(aSite(), now);
  expect(filterZones(zones, "broken hill").map((zone) => zone.id)).toEqual([
    "Australia/Broken_Hill",
  ]);
  expect(filterZones(zones, "aedt").map((zone) => zone.id)).toContain(
    "Australia/Sydney",
  );
  expect(filterZones(zones, "")).toHaveLength(zones.length);
  expect(filterZones(zones, "nowhere at all")).toEqual([]);
});

test("says where the time zone comes from", () => {
  expect(zoneSource(aSite())).toBe("From its location's state in HRT (QLD).");
  expect(zoneSource(aSite({ timezone: "Australia/Sydney" }))).toBe(
    "Set here: its location in HRT is in QLD, which is Australia/Brisbane.",
  );
});

test("the returning-visitor days are a whole number from 1 to 365", () => {
  expect(returningDays(" 90 ")).toEqual({ days: 90 });
  expect(returningDays("1")).toEqual({ days: 1 });
  expect(returningDays("365")).toEqual({ days: 365 });
  for (const typed of ["", "0", "366", "1.5", "-3", "ninety", "1e2"]) {
    expect(returningDays(typed)).toEqual({ problem: RETURNING_DAYS_PROBLEM });
  }
});
