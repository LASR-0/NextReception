import { plainText, TimeOfDay, TimeZone } from "@nextreception/contract";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { HttpError } from "./errors.js";
import { parseBody } from "./parse-body.js";

// An invented request body, strict as every request schema is.
const Example = z.strictObject({
  label: z.string().min(2).max(10),
  minutes: z.number().int().max(120),
  scope: z.enum(["PEOPLE", "DEPARTMENTS"]),
  at: z.iso.datetime(),
  fields: z
    .array(
      z.strictObject({
        title: z.string(),
        options: z.array(z.string()).min(2),
      }),
    )
    .max(3),
  phone: z
    .string()
    .refine((v) => v.startsWith("0"), {
      error: "A phone number starts with 0.",
      params: { rule: "phone_starts_with_zero" },
    })
    .optional(),
});

const good = {
  label: "Visitor",
  minutes: 60,
  scope: "PEOPLE",
  at: "2026-12-03T05:00:00.000Z",
  fields: [{ title: "Inducted?", options: ["Yes", "No"] }],
};

function refusal(body: unknown): HttpError {
  try {
    parseBody(Example, body);
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error("parseBody accepted it");
}

test("gives back a body that fits", () => {
  expect(parseBody(Example, good)).toEqual(good);
});

describe("refuses with 400, naming the path and rule", () => {
  test.each<[string, Record<string, unknown>, string, string, string]>([
    [
      "a missing field",
      { label: undefined },
      "label",
      "required",
      '"label" is missing.',
    ],
    [
      "the wrong kind of value",
      { minutes: "60" },
      "minutes",
      "wrong_type",
      '"minutes" isn\'t the right kind of value.',
    ],
    [
      "a field it doesn't take",
      { colour: "red" },
      "colour",
      "unknown_field",
      '"colour" isn\'t something this accepts.',
    ],
    [
      "text too short",
      { label: "V" },
      "label",
      "too_short",
      '"label" needs at least 2 characters.',
    ],
    [
      "text too long",
      { label: "Visiting someone" },
      "label",
      "too_long",
      '"label" can be at most 10 characters.',
    ],
    [
      "a number too large",
      { minutes: 600 },
      "minutes",
      "too_large",
      '"minutes" must be at most 120.',
    ],
    [
      "a value not in the list",
      { scope: "EVERYONE" },
      "scope",
      "not_allowed",
      '"scope" isn\'t one of the allowed values.',
    ],
    [
      "the wrong format",
      { at: "tomorrow" },
      "at",
      "wrong_format",
      '"at" isn\'t in the right format.',
    ],
    [
      "too few in a nested list",
      { fields: [{ title: "Inducted?", options: ["Yes"] }] },
      "fields[0].options",
      "too_few",
      '"fields[0].options" needs at least 2.',
    ],
    [
      "too many in a list",
      { fields: Array(4).fill(good.fields[0]) },
      "fields",
      "too_many",
      '"fields" can have at most 3.',
    ],
    [
      "a rule of our own, in its own words",
      { phone: "4123" },
      "phone",
      "phone_starts_with_zero",
      "A phone number starts with 0.",
    ],
  ])("%s", (_case, change, path, rule, message) => {
    const error = refusal({ ...good, ...change });
    expect(error.status).toBe(400);
    expect(error.code).toBe("bad_request");
    expect(error.details).toEqual([{ path, rule }]);
    expect(error.message).toBe(message);
  });

  test("a missing body", () => {
    const error = refusal(undefined);
    expect(error.details).toEqual([{ path: "", rule: "required" }]);
    expect(error.message).toBe("The request needs a JSON body.");
  });

  test("a body that isn't an object", () => {
    expect(refusal([good]).details).toEqual([{ path: "", rule: "wrong_type" }]);
  });
});

test("lists every problem, describing the first and counting the rest", () => {
  const error = refusal({ ...good, label: "V", minutes: 600, colour: "red" });
  expect(error.details).toEqual([
    { path: "label", rule: "too_short" },
    { path: "minutes", rule: "too_large" },
    { path: "colour", rule: "unknown_field" },
  ]);
  expect(error.message).toBe(
    '"label" needs at least 2 characters. (And 2 more problems.)',
  );
});

test("never repeats what was sent", () => {
  const error = refusal({ ...good, label: "secret-value-1234", scope: "x9" });
  expect(JSON.stringify(error.details)).not.toMatch(/secret|x9/);
  expect(error.message).not.toMatch(/secret|x9/);
});

describe("the contract's shared pieces (B3), naming the field", () => {
  const Settings = z.strictObject({
    endOfDaySignOut: TimeOfDay,
    timezone: TimeZone,
    welcomeText: plainText({ max: 200, multiline: true }),
  });
  const settings = {
    endOfDaySignOut: "23:59",
    timezone: "Australia/Brisbane",
    welcomeText: "  Welcome.\r\nPlease sign in.  ",
  };

  const refused = (change: object) => {
    try {
      parseBody(Settings, { ...settings, ...change });
    } catch (error) {
      if (error instanceof HttpError) return error;
      throw error;
    }
    throw new Error("parseBody accepted it");
  };

  test("gives back the text trimmed, with its line breaks as \\n", () => {
    expect(parseBody(Settings, settings).welcomeText).toBe(
      "Welcome.\nPlease sign in.",
    );
  });

  test.each([
    [{ endOfDaySignOut: "25:00" }, "endOfDaySignOut", "time_of_day"],
    [{ endOfDaySignOut: "9am" }, "endOfDaySignOut", "time_of_day"],
    [{ timezone: "Australia/Atlantis" }, "timezone", "time_zone"],
    [{ welcomeText: "Hi\u0007" }, "welcomeText", "control_character"],
    [{ welcomeText: "Hi\u202E" }, "welcomeText", "invisible_character"],
  ])("%j", (change, path, rule) => {
    const error = refused(change);
    expect(error.status).toBe(400);
    expect(error.details).toEqual([{ path, rule }]);
  });

  test("describes the rule in its own words", () => {
    expect(refused({ endOfDaySignOut: "9am" }).message).toBe(
      "A time of day is 24-hour HH:MM, like 09:00 or 17:30.",
    );
  });
});
