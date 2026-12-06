import { describe, expect, test } from "vitest";
import type { z } from "zod";
import {
  IconPreset,
  iconPictures,
  integerChoice,
  plainText,
  TimeOfDay,
  TimeZone,
} from "./index.js";

// Brief 2's B3: the pieces the configuration schemas are built from. A value
// that breaks one of our own rules is refused with that rule's name, which
// the API passes on in the error's details.

const rulesBroken = (schema: z.ZodType, value: unknown): string[] => {
  const result = schema.safeParse(value);
  if (result.success) return [];
  return result.error.issues.map((issue) =>
    issue.code === "custom" && typeof issue.params?.rule === "string"
      ? issue.params.rule
      : issue.code,
  );
};

describe("TimeOfDay", () => {
  test.each(["00:00", "09:05", "17:30", "23:59"])("accepts %s", (time) => {
    expect(TimeOfDay.parse(time)).toBe(time);
  });

  test.each(["25:00", "24:00", "9am", "9:00", "09:60", "0900", " 09:00", ""])(
    "refuses %j",
    (time) => {
      expect(rulesBroken(TimeOfDay, time)).toEqual(["time_of_day"]);
    },
  );
});

describe("TimeZone", () => {
  test.each([
    "Australia/Brisbane",
    "Australia/Perth",
    "Pacific/Auckland",
    "Etc/GMT-10",
    "UTC",
  ])("accepts %s", (zone) => {
    expect(TimeZone.parse(zone)).toBe(zone);
  });

  test("keeps a current name, which Intl would spell the old way", () => {
    expect(TimeZone.parse("Asia/Kolkata")).toBe("Asia/Kolkata");
  });

  test.each([
    "Mars/Olympus_Mons",
    "Brisbane",
    "+10:00",
    "-05",
    " Australia/Perth",
    "",
  ])("refuses %j", (zone) => {
    expect(rulesBroken(TimeZone, zone)).toEqual(["time_zone"]);
  });
});

describe("plainText", () => {
  const line = plainText({ max: 10 });
  const lines = plainText({ max: 40, multiline: true });

  test("trims, then counts what's left", () => {
    expect(line.parse("  Visitor  ")).toBe("Visitor");
    expect(line.parse(`  ${"a".repeat(10)}  `)).toBe("a".repeat(10));
    expect(rulesBroken(line, "a".repeat(11))).toEqual(["too_big"]);
  });

  test("keeps letters from any language, accents and emoji", () => {
    expect(line.parse("Café Ngā 👋")).toBe("Café Ngā 👋");
  });

  test("can be required to have something after the trim", () => {
    expect(rulesBroken(line.min(1), "   ")).toEqual(["too_small"]);
  });

  test.each(["Two\nlines", "Two\r\nlines", "Two\u2028lines"])(
    "refuses a line break in one-line text: %j",
    (text) => {
      expect(rulesBroken(line, text)).toEqual(["line_break"]);
    },
  );

  test("keeps line breaks in multi-line text, each as \\n", () => {
    expect(lines.parse("One\r\nTwo\rThree\u2029Four")).toBe(
      "One\nTwo\nThree\nFour",
    );
  });

  test.each([
    ["a bell", "Ding\u0007"],
    ["a tab", "Tab\there"],
    ["a nul", "Nul\u0000"],
    ["DEL", "Del\u007F"],
    ["a C1 control", "C1\u009B"],
  ])("refuses %s, in either kind", (_case, text) => {
    expect(rulesBroken(line, text)).toEqual(["control_character"]);
    expect(rulesBroken(lines, text)).toEqual(["control_character"]);
  });

  test.each([
    ["a right-to-left override", "abc\u202Edef"],
    ["a left-to-right isolate", "abc\u2066def"],
    ["a right-to-left mark", "abc\u200Fdef"],
    ["the Arabic letter mark", "abc\u061Cdef"],
    ["a zero-width space", "ab\u200Bcd"],
    ["a zero-width joiner", "ab\u200Dcd"],
    ["a word joiner", "ab\u2060cd"],
    ["an invisible plus", "ab\u2064cd"],
    ["a byte order mark inside", "ab\uFEFFcd"],
  ])("refuses %s (D62)", (_case, text) => {
    expect(rulesBroken(line, text)).toEqual(["invisible_character"]);
  });

  test("names every rule broken at once", () => {
    expect(rulesBroken(line, "a\u0007\u202E\nbcdefghijk")).toEqual([
      "too_big",
      "line_break",
      "control_character",
      "invisible_character",
    ]);
  });

  test("refuses what isn't text", () => {
    expect(rulesBroken(line, 12)).toEqual(["invalid_type"]);
  });
});

describe("integerChoice", () => {
  const seconds = integerChoice([30, 60, 120]);

  test("accepts each value", () => {
    for (const value of [30, 60, 120]) {
      expect(seconds.parse(value)).toBe(value);
    }
  });

  test("refuses another number, naming the choices", () => {
    const result = seconds.safeParse(45);
    expect(result.error?.issues).toMatchObject([
      {
        code: "custom",
        params: { rule: "not_allowed" },
        message: "Choose 30, 60 or 120.",
      },
    ]);
  });

  test("refuses what isn't a whole number", () => {
    expect(rulesBroken(seconds, 30.5)).toEqual(["invalid_type"]);
    expect(rulesBroken(seconds, "30")).toEqual(["invalid_type"]);
  });
});

describe("icon presets (D58)", () => {
  test("give each preset an Octicon and an SF Symbol", () => {
    expect(Object.keys(iconPictures).sort()).toEqual(
      [...IconPreset.options].sort(),
    );
    for (const picture of Object.values(iconPictures)) {
      expect(picture.octicon).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(picture.sfSymbol).toMatch(/^[a-z0-9]+(\.[a-z0-9]+)*$/);
    }
  });

  test("never show two presets as the same picture", () => {
    const pictures = Object.values(iconPictures);
    expect(new Set(pictures.map((p) => p.octicon)).size).toBe(pictures.length);
    expect(new Set(pictures.map((p) => p.sfSymbol)).size).toBe(pictures.length);
  });
});
