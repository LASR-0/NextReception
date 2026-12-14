import { expect, test } from "vitest";
import { latestLeave, windowEnd } from "./visit-window.js";

// When a visit window can end (brief 4, F1; D90): today in the site's zone,
// still to come, and no later than its end-of-day sign-out.

const SITE = { timezone: "Australia/Brisbane", endOfDaySignOut: "17:30" };
// 10:00 am in Brisbane.
const NOW = new Date("2026-12-11T00:00:00Z");

test("a time later today, up to the end-of-day sign-out", () => {
  expect(windowEnd("14:30", NOW, SITE)).toEqual({
    ok: true,
    at: new Date("2026-12-11T04:30:00Z"),
  });
  expect(windowEnd("17:30", NOW, SITE)).toEqual({
    ok: true,
    at: new Date("2026-12-11T07:30:00Z"),
  });
});

test("refuses a time that has passed, or is now", () => {
  for (const until of ["09:00", "10:00"]) {
    expect(windowEnd(until, NOW, SITE)).toMatchObject({
      ok: false,
      rule: "window_in_past",
    });
  }
});

test("refuses a time after the end-of-day sign-out, saying when that is", () => {
  expect(windowEnd("17:31", NOW, SITE)).toEqual({
    ok: false,
    rule: "window_after_end_of_day",
    message:
      "Pick a time no later than 5:30 pm AEST, when everyone still here is signed out.",
  });
});

test("refuses anything that isn't HH:MM", () => {
  for (const until of ["", "9:00", "24:00", "14:60", "2pm", "14:30:00"]) {
    expect(windowEnd(until, NOW, SITE), until).toMatchObject({
      ok: false,
      rule: "time_of_day",
    });
  }
});

test("reads the time in the site's own zone", () => {
  const perth = { timezone: "Australia/Perth", endOfDaySignOut: "23:59" };
  // 8:00 am in Perth.
  expect(windowEnd("14:30", NOW, perth)).toEqual({
    ok: true,
    at: new Date("2026-12-11T06:30:00Z"),
  });
});

test("the latest it can end now is the end-of-day sign-out", () => {
  // 5:30 pm in Brisbane.
  expect(latestLeave(NOW, SITE)).toEqual(new Date("2026-12-11T07:30:00Z"));
  expect(windowEnd("17:30", NOW, SITE)).toMatchObject({ ok: true });
});

test("and no later than today, once today's sign-out has passed", () => {
  // 6:00 pm in Brisbane: the next sign-out is tomorrow's, but a window is
  // a time today, so 11:59 pm.
  const evening = new Date("2026-12-11T08:00:00Z");
  expect(latestLeave(evening, SITE)).toEqual(new Date("2026-12-11T13:59:00Z"));
  expect(windowEnd("23:59", evening, SITE)).toMatchObject({ ok: true });
});
