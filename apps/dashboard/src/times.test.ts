import { describe, expect, test } from "vitest";
import {
  addDays,
  dayIn,
  formatDate,
  formatDay,
  formatMoment,
  formatTime,
  timeField,
  zoneCity,
  zoneName,
} from "./times.js";

// 9:05 am on Monday 14 December 2026 in Brisbane: still Sunday the 13th
// in UTC, and summer time in Sydney and Adelaide.
const MONDAY = "2026-12-13T23:05:00Z";

describe("times in a site's zone", () => {
  test("show the site's own time, not the browser's", () => {
    expect(formatTime(MONDAY, "Australia/Brisbane")).toBe("9:05 am");
    expect(formatTime(MONDAY, "Australia/Sydney")).toBe("10:05 am");
    expect(formatTime(MONDAY, "Australia/Perth")).toBe("7:05 am");
    expect(formatTime(MONDAY, "Australia/Adelaide")).toBe("9:35 am");
  });

  test("take a Date as well as the API's ISO strings", () => {
    expect(formatTime(new Date(MONDAY), "Australia/Brisbane")).toBe("9:05 am");
  });

  test("show the site's day, which can differ from UTC's", () => {
    expect(formatDay(MONDAY, "Australia/Brisbane")).toBe("Mon, 14 Dec 2026");
    expect(formatDay(MONDAY, "UTC")).toBe("Sun, 13 Dec 2026");
    expect(dayIn("Australia/Brisbane", MONDAY)).toBe("2026-12-14");
    expect(dayIn("UTC", MONDAY)).toBe("2026-12-13");
  });

  test("show a moment with its day", () => {
    expect(formatMoment(MONDAY, "Australia/Perth")).toBe(
      "14 Dec 2026, 7:05 am",
    );
  });

  test("name the zone as it is at that moment, summer time included", () => {
    expect(zoneName("Australia/Brisbane", MONDAY)).toBe("AEST");
    expect(zoneName("Australia/Sydney", MONDAY)).toBe("AEDT");
    expect(zoneName("Australia/Sydney", "2026-07-01T00:00:00Z")).toBe("AEST");
    expect(zoneName("Australia/Perth", MONDAY)).toBe("AWST");
  });

  test("write out a day for a header, whatever the browser's zone", () => {
    expect(formatDate("2026-12-14")).toBe("Monday 14 December 2026");
  });

  test("name the place a zone is named after", () => {
    expect(zoneCity("Australia/Perth")).toBe("Perth");
    expect(zoneCity("Australia/Broken_Hill")).toBe("Broken Hill");
    expect(zoneCity("UTC")).toBe("UTC");
  });

  test("give a time field's value, 24-hour, in the site's zone", () => {
    expect(timeField(MONDAY, "Australia/Brisbane")).toBe("09:05");
    expect(timeField("2026-12-14T07:00:00Z", "Australia/Brisbane")).toBe(
      "17:00",
    );
    expect(timeField("2026-12-13T14:00:00Z", "Australia/Brisbane")).toBe(
      "00:00",
    );
  });
});

test("addDays counts calendar days, across months and years", () => {
  expect(addDays("2026-12-14", 90)).toBe("2027-03-14");
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
});
