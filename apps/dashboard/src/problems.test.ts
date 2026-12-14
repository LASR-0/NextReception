import { describe, expect, test } from "vitest";
import type { Refusal } from "./api.js";
import {
  ALSO_WRONG,
  SOMETHING_ELSE,
  problemAbove,
  problemAt,
} from "./problems.js";

// A refused button: its first problem described, a second only named.
const refused: Refusal = {
  state: "refused",
  status: 400,
  code: "bad_request",
  message: "A choice question needs at least two options.",
  details: [
    { path: "fields[2].options", rule: "choice_needs_two_options" },
    { path: "label", rule: "required" },
  ],
};

describe("a problem against its field", () => {
  test("the first problem's field gets the API's message", () => {
    expect(problemAt(refused, "fields[2].options")).toBe(
      "A choice question needs at least two options.",
    );
  });

  test("another field with a problem is marked too", () => {
    expect(problemAt(refused, "label")).toBe(ALSO_WRONG);
  });

  test("a field without a problem, or no refusal, shows nothing", () => {
    expect(problemAt(refused, "description")).toBeNull();
    expect(problemAt(refused, "fields[2]")).toBeNull();
    expect(problemAt(null, "label")).toBeNull();
  });
});

describe("the banner above the form", () => {
  test("shows nothing when every problem has its field", () => {
    expect(problemAbove(refused, ["label", "fields[2].options"])).toBeNull();
    expect(problemAbove(null, [])).toBeNull();
  });

  test("shows the message when the first problem has no field here", () => {
    expect(problemAbove(refused, ["label"])).toBe(refused.message);
  });

  test("says so when a later problem has no field here", () => {
    expect(problemAbove(refused, ["fields[2].options"])).toBe(SOMETHING_ELSE);
  });

  test("shows the message of a refusal with no details", () => {
    const forbidden: Refusal = {
      state: "refused",
      status: 403,
      code: "forbidden",
      message: "Only admins can do that.",
      details: [],
    };
    expect(problemAbove(forbidden, ["label"])).toBe("Only admins can do that.");
  });
});
