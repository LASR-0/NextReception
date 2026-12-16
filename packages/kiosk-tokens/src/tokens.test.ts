import { THEME_COLOURS } from "@nextreception/contract";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  COLOUR_TOKENS,
  SWIFT_TOKENS_PATH,
  declarations,
  points,
  primerCssDir,
  primerVersion,
  resolved,
  swiftName,
  swiftTokens,
  themeColours,
} from "./tokens.js";

// The kiosk's Swift tokens (brief 6, D120).

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("the committed Swift tokens match @primer/primitives (run `pnpm --filter @nextreception/kiosk-tokens generate`)", () => {
  expect(readFileSync(join(root, SWIFT_TOKENS_PATH), "utf8")).toBe(
    swiftTokens(primerCssDir(), primerVersion()),
  );
});

test("the dashboard's Primer is the one the kiosk's tokens come from", () => {
  const dashboard: unknown = JSON.parse(
    readFileSync(join(root, "apps", "dashboard", "package.json"), "utf8"),
  );
  expect(dashboard).toMatchObject({
    dependencies: { "@primer/primitives": primerVersion() },
  });
});

test("every colour an organisation's theme may change is a token", () => {
  for (const name of THEME_COLOURS) expect(COLOUR_TOKENS).toContain(name);
});

describe("Primer's colours", () => {
  test.each(["light", "dark"] as const)(
    "%s gives every token in hex",
    (theme) => {
      const colours = themeColours(primerCssDir(), theme);
      expect(colours.map(([name]) => name)).toEqual([...COLOUR_TOKENS]);
      for (const [, hex] of colours) expect(hex).toMatch(/^#[0-9a-f]{6,8}$/);
    },
  );

  test("follows a var() to the colour it names", () => {
    const values = declarations(
      ":root { --a: var(--b); --b: var(--c); --c: #1F883D; }",
    );
    expect(resolved(values, "a")).toBe("#1F883D");
  });

  test("refuses a var() that names nothing, or itself", () => {
    expect(() => resolved(declarations("--a: var(--b);"), "a")).toThrow(
      "Primer has no --b",
    );
    expect(() => resolved(declarations("--a: var(--a);"), "a")).toThrow(
      "refers to itself",
    );
  });

  test("keeps a theme's first declaration of each", () => {
    expect(declarations("--a: #000000; --a: #ffffff;").get("a")).toBe(
      "#000000",
    );
  });
});

test("sizes are points, 16 to the rem", () => {
  expect(points("3rem")).toBe(48);
  expect(points("0.1875rem")).toBe(3);
  expect(points("12px")).toBe(12);
  expect(() => points("1em")).toThrow("Not a size");
});

test("Swift names are camel case", () => {
  expect(swiftName("fgColor-default")).toBe("fgColorDefault");
  expect(swiftName("fgColor-onEmphasis")).toBe("fgColorOnEmphasis");
  expect(swiftName("button-primary-bgColor-rest")).toBe(
    "buttonPrimaryBgColorRest",
  );
});
