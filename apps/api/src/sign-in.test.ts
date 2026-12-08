import { describe, expect, test } from "vitest";
import { expectedOutAt } from "./sign-in.js";

// When a visit's window ends (D79), in the site's own time.

const brisbane = {
  timezone: "Australia/Brisbane",
  workdayEndsAt: "17:00",
  endOfDaySignOut: "23:59",
};
// Brisbane is UTC+10 all year.
const at = (iso: string) => new Date(iso);

describe("expectedOutAt", () => {
  test("is the button's length from now, when it sets one", () => {
    expect(expectedOutAt(at("2026-12-08T22:00:00Z"), 90, brisbane)).toEqual(
      at("2026-12-08T23:30:00Z"),
    );
  });

  test("is the working day's end, while it's still to come", () => {
    // 9 am in Brisbane: 5 pm the same day.
    expect(expectedOutAt(at("2026-12-07T23:00:00Z"), null, brisbane)).toEqual(
      at("2026-12-08T07:00:00Z"),
    );
  });

  test("is the end-of-day sign-out after the working day has ended, or with none set", () => {
    // 6 pm in Brisbane: 11:59 pm.
    expect(expectedOutAt(at("2026-12-08T08:00:00Z"), null, brisbane)).toEqual(
      at("2026-12-08T13:59:00Z"),
    );
    expect(
      expectedOutAt(at("2026-12-07T23:00:00Z"), null, {
        ...brisbane,
        workdayEndsAt: null,
      }),
    ).toEqual(at("2026-12-08T13:59:00Z"));
  });

  test("is tomorrow's end-of-day sign-out once today's has passed", () => {
    // 11:59:30 pm in Brisbane.
    expect(expectedOutAt(at("2026-12-08T13:59:30Z"), null, brisbane)).toEqual(
      at("2026-12-09T13:59:00Z"),
    );
  });

  test("is an end-of-day sign-out after midnight when it comes before the working day's end", () => {
    const lateSite = { ...brisbane, endOfDaySignOut: "02:00" };
    // 1 am: the sign-out at 2 am comes before 5 pm.
    expect(expectedOutAt(at("2026-12-07T15:00:00Z"), null, lateSite)).toEqual(
      at("2026-12-07T16:00:00Z"),
    );
    // 9 am: 5 pm comes first.
    expect(expectedOutAt(at("2026-12-07T23:00:00Z"), null, lateSite)).toEqual(
      at("2026-12-08T07:00:00Z"),
    );
    // 6 pm: 2 am tomorrow.
    expect(expectedOutAt(at("2026-12-08T08:00:00Z"), null, lateSite)).toEqual(
      at("2026-12-08T16:00:00Z"),
    );
  });

  test("follows the site's zone across daylight saving", () => {
    const sydney = { ...brisbane, timezone: "Australia/Sydney" };
    // Sydney is UTC+11 in December, UTC+10 in June.
    expect(expectedOutAt(at("2026-12-07T22:00:00Z"), null, sydney)).toEqual(
      at("2026-12-08T06:00:00Z"),
    );
    expect(expectedOutAt(at("2026-06-07T23:00:00Z"), null, sydney)).toEqual(
      at("2026-06-08T07:00:00Z"),
    );
    // On 4 Oct 2026 Sydney's clocks go from 2 am to 3 am: an end-of-day
    // sign-out at 2:30 am that day moves forward by the hour skipped, to
    // 3:30 am (UTC+11).
    expect(
      expectedOutAt(at("2026-10-03T15:30:00Z"), null, {
        ...sydney,
        workdayEndsAt: null,
        endOfDaySignOut: "02:30",
      }),
    ).toEqual(at("2026-10-03T16:30:00Z"));
  });
});
