import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// The kiosk app's design tokens (brief 6, D120): Primer's colours, spacing
// and radius, read from @primer/primitives, the same package and version
// the dashboard uses, and the kiosk's own type and sizes from the design
// system, written out as one Swift file the app compiles. No organisation's
// colours are here: those come from the server, over these (KioskTheme).
//
// The Swift file holds values only, no SwiftUI, so it compiles and is
// tested on Linux with the rest of the app's logic. Colours are hex
// strings, like the server's theme, so one parser reads both; the app
// picks light or dark by the site's setting, not the iPad's.

// Primer's colour tokens the kiosk uses, by their CSS names: text,
// grounds, borders and the primary button, including every colour an
// organisation's theme may change (the contract's THEME_COLOURS).
export const COLOUR_TOKENS = [
  "fgColor-default",
  "fgColor-muted",
  "fgColor-onEmphasis",
  "fgColor-accent",
  "fgColor-success",
  "fgColor-attention",
  "fgColor-danger",
  "fgColor-done",
  "bgColor-default",
  "bgColor-muted",
  "bgColor-inset",
  "bgColor-emphasis",
  "bgColor-accent-emphasis",
  "bgColor-accent-muted",
  "bgColor-success-emphasis",
  "bgColor-success-muted",
  "bgColor-attention-emphasis",
  "bgColor-attention-muted",
  "bgColor-danger-emphasis",
  "bgColor-danger-muted",
  "bgColor-done-muted",
  "borderColor-default",
  "borderColor-muted",
  "borderColor-accent-emphasis",
  "borderColor-danger-emphasis",
  "button-primary-bgColor-rest",
  "button-primary-bgColor-hover",
  "button-primary-bgColor-active",
  "button-primary-bgColor-disabled",
  "button-primary-fgColor-rest",
] as const;

// Primer's spacing and radius tokens the kiosk uses.
const SPACING = [4, 8, 12, 16, 24, 32, 48, 64] as const;
const RADII = ["small", "medium", "large", "full"] as const;

// The kiosk's own type styles (the design system's kiosk.md), for an iPad
// read at arm's length: sizes in points, weights as CSS numbers.
export const KIOSK_TYPE = [
  ["welcome", 56, 1.15, 600, "The home screen's welcome."],
  ["title", 36, 1.25, 600, "Screen titles and the button screen's message."],
  ["question", 30, 1.3, 600, "The question on each question screen."],
  [
    "body",
    22,
    1.45,
    400,
    "Answers, list rows, button descriptions. Never smaller.",
  ],
  ["button", 22, 1.2, 600, "Button and tile labels."],
  ["caption", 17, 1.4, 400, "The privacy notice and small print only."],
] as const;

// The kiosk's own sizes, in points (kiosk.md): not Primer's.
const KIOSK_SIZES = [
  ["targetMin", 64, "The smallest thing a visitor can tap."],
  ["tileMinWidth", 200, "A button tile's smallest width."],
  ["tileMinHeight", 160, "A button tile's smallest height."],
] as const;

export type Theme = "light" | "dark";

// Where @primer/primitives keeps its built CSS.
export function primerCssDir(): string {
  const require = createRequire(import.meta.url);
  return join(
    dirname(require.resolve("@primer/primitives/package.json")),
    "dist",
    "css",
  );
}

export function primerVersion(): string {
  const require = createRequire(import.meta.url);
  const manifest: unknown = require("@primer/primitives/package.json");
  if (
    typeof manifest === "object" &&
    manifest !== null &&
    "version" in manifest &&
    typeof manifest.version === "string"
  ) {
    return manifest.version;
  }
  throw new Error("@primer/primitives has no version");
}

// Every custom property a stylesheet declares, first declaration of each
// winning (Primer's theme files repeat each set for the system setting).
export function declarations(css: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of css.matchAll(/--([A-Za-z0-9-]+):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined && !found.has(name)) {
      found.set(name, value.trim());
    }
  }
  return found;
}

// A property's value with each var() followed to what it names.
export function resolved(values: Map<string, string>, name: string): string {
  const seen = new Set<string>();
  let current = name;
  for (;;) {
    if (seen.has(current)) throw new Error(`--${name} refers to itself`);
    seen.add(current);
    const value = values.get(current);
    if (value === undefined) throw new Error(`Primer has no --${current}`);
    const reference = /^var\(--([A-Za-z0-9-]+)\)$/.exec(value);
    if (reference?.[1] === undefined) return value;
    current = reference[1];
  }
}

const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/;

// A theme's colours, in COLOUR_TOKENS' order, each in hex.
export function themeColours(cssDir: string, theme: Theme): [string, string][] {
  const values = declarations(
    readFileSync(join(cssDir, "functional", "themes", `${theme}.css`), "utf8"),
  );
  return COLOUR_TOKENS.map((name) => {
    const value = resolved(values, name).toLowerCase();
    if (!HEX.test(value)) {
      throw new Error(
        `Primer's ${theme} --${name} isn't a hex colour: ${value}`,
      );
    }
    return [name, value];
  });
}

// A size in points from Primer's rem (16 to the rem) or px.
export function points(value: string): number {
  const match = /^(-?\d*\.?\d+)(rem|px)$/.exec(value);
  if (match?.[1] === undefined) throw new Error(`Not a size: ${value}`);
  const amount = Number(match[1]);
  return match[2] === "rem" ? amount * 16 : amount;
}

function sizes(cssDir: string): {
  spacing: [number, number][];
  radii: [string, number][];
} {
  const base = declarations(
    readFileSync(join(cssDir, "base", "size", "size.css"), "utf8"),
  );
  const radius = declarations(
    readFileSync(join(cssDir, "functional", "size", "radius.css"), "utf8"),
  );
  return {
    spacing: SPACING.map((step) => [
      step,
      points(resolved(base, `base-size-${String(step)}`)),
    ]),
    radii: RADII.map((name) => [
      name,
      points(resolved(radius, `borderRadius-${name}`)),
    ]),
  };
}

// "button-primary-bgColor-rest" to "buttonPrimaryBgColorRest".
export function swiftName(token: string): string {
  const [first = "", ...rest] = token.split("-");
  return (
    first +
    rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("")
  );
}

// A number as Swift writes a Double: 56, 1.15.
const swiftNumber = (value: number) => String(value);

// The Swift file, from the CSS in cssDir.
export function swiftTokens(cssDir: string, version: string): string {
  const light = themeColours(cssDir, "light");
  const dark = themeColours(cssDir, "dark");
  const { spacing, radii } = sizes(cssDir);
  const colourTable = (colours: [string, string][]) =>
    colours.map(([name, hex]) => `        .${swiftName(name)}: "${hex}",`);

  return [
    "// The kiosk's design tokens (brief 6, D120). Generated by",
    `// packages/kiosk-tokens from @primer/primitives ${version} (MIT, GitHub) and`,
    "// the kiosk's own type and sizes. Don't edit: run",
    "// `pnpm --filter @nextreception/kiosk-tokens generate` and commit it.",
    "",
    "/// One of Primer's colour tokens the kiosk uses. Its raw value is its CSS",
    "/// name, which is also how the server's theme names it (KioskThemeColours).",
    "public enum ColourToken: String, CaseIterable, Sendable {",
    ...COLOUR_TOKENS.map((name) => `    case ${swiftName(name)} = "${name}"`),
    "}",
    "",
    "/// Primer's own colours, in hex (#rrggbb or #rrggbbaa), for each theme.",
    "public enum PrimerColours {",
    "    public static let light: [ColourToken: String] = [",
    ...colourTable(light),
    "    ]",
    "",
    "    public static let dark: [ColourToken: String] = [",
    ...colourTable(dark),
    "    ]",
    "}",
    "",
    "/// A text style: its size in points, its line height as a multiple of the",
    "/// size, and its weight as a CSS number (400 regular, 600 semibold).",
    "public struct TypeStyle: Hashable, Sendable {",
    "    public let size: Double",
    "    public let lineHeight: Double",
    "    public let weight: Int",
    "}",
    "",
    "/// The kiosk's text styles. Dynamic Type scales them (D128).",
    "public enum KioskType {",
    ...KIOSK_TYPE.flatMap(([name, size, lineHeight, weight, usage], i) => [
      ...(i === 0 ? [] : [""]),
      `    /// ${usage}`,
      `    public static let ${name} = TypeStyle(size: ${swiftNumber(size)}, lineHeight: ${swiftNumber(lineHeight)}, weight: ${String(weight)})`,
    ]),
    "}",
    "",
    "/// Primer's spacing scale, in points: `Spacing.s48` is base-size-48.",
    "public enum Spacing {",
    ...spacing.map(
      ([step, value]) =>
        `    public static let s${String(step)}: Double = ${swiftNumber(value)}`,
    ),
    "}",
    "",
    "/// Primer's corner radii, in points.",
    "public enum Radius {",
    ...radii.map(
      ([name, value]) =>
        `    public static let ${name}: Double = ${swiftNumber(value)}`,
    ),
    "}",
    "",
    "/// The kiosk's own sizes, in points.",
    "public enum KioskSize {",
    ...KIOSK_SIZES.flatMap(([name, value, usage], i) => [
      ...(i === 0 ? [] : [""]),
      `    /// ${usage}`,
      `    public static let ${name}: Double = ${swiftNumber(value)}`,
    ]),
    "}",
    "",
  ].join("\n");
}

// Where the Swift file is committed, from the repository's root.
export const SWIFT_TOKENS_PATH =
  "apps/kiosk-ios/KioskCore/Sources/KioskCore/Tokens.swift";
