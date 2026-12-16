import {
  type KioskTheme,
  KioskThemeColours,
  THEME_COLOURS,
} from "@nextreception/contract";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { ConfigError } from "./config.js";

// The organisation's theme (brief 5, A4; D108): its own colours in place
// of a few of Primer's, in the dashboard's light and dark themes. They come
// from a file named by ORGANISATION_THEME_FILE, so no deployment's colours
// are in the code. It's read once at startup, like the logo; replacing it
// takes a restart. Without it, the dashboard keeps Primer's colours.
//
// The file is JSON: a "light" and a "dark" set, each giving any of the
// colours below in hex.
//
//   {
//     "light": { "fgColor-accent": "#0969da", ... },
//     "dark": { "fgColor-accent": "#4493f8", ... }
//   }
//
// The colours a theme may change: the accent and the primary button, and
// nothing else (the design system), the button pressed and disabled
// included so it never shows Primer's green (Luke, 14 Dec). Each is one of
// Primer's CSS variables, so the theme changes variables and restyles no
// component; the disabled button's border follows its background. The
// list is the contract's, as the kiosk gets the same colours (D120).
export { THEME_COLOURS };

export interface Theme {
  // The stylesheet the dashboard loads (GET /api/organisation/theme.css).
  css: string;
  // A short hash of it, for the stylesheet's ETag.
  version: string;
  // The same colours for the kiosk's configuration, lower-cased.
  colours: KioskTheme;
}

export const THEME_MAX_BYTES = 16_384;
const SETTING = "ORGANISATION_THEME_FILE";

// Hex only (#rgb, #rgba, #rrggbb or #rrggbbaa): nothing else can reach the
// stylesheet, so the file can't add CSS of its own.
const ThemeFile = z.strictObject({
  light: KioskThemeColours,
  dark: KioskThemeColours,
});
type ThemeFile = z.infer<typeof ThemeFile>;

// Each thing wrong with the file, in words that name the setting.
function problemsWith(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.join(".");
    switch (issue.code) {
      case "unrecognized_keys":
        return where === ""
          ? `${SETTING} may only have "light" and "dark", not ${issue.keys.join(", ")}`
          : `${SETTING}'s ${where} names ${issue.keys.join(", ")}, which a theme can't change (it can change ${THEME_COLOURS.join(", ")})`;
      case "invalid_format":
        return `${SETTING}'s ${where} must be a colour in hex, like #0969da`;
      default:
        return where === "" || where === "light" || where === "dark"
          ? `${SETTING} must have "light" and "dark", each a set of colours`
          : `${SETTING}'s ${where} must be a colour in hex, like #0969da`;
    }
  });
}

// One set of colours as CSS declarations, in the order THEME_COLOURS has
// them.
const declarations = (colours: ThemeFile["light"], indent: string) =>
  THEME_COLOURS.filter((name) => colours[name] !== undefined)
    .map(
      (name) => `${indent}--${name}: ${String(colours[name]).toLowerCase()};`,
    )
    .join("\n");

// The stylesheet. Its selectors are Primer's own for the light and dark
// themes (index.html picks them, following the person's system setting),
// each with "html" added, so the theme wins over Primer's colours whichever
// stylesheet loads last. An element inside the page set to light or dark
// (the kiosk's preview, in the site's theme) gets the theme's colours too.
export function themeCss(file: ThemeFile): string {
  const light = declarations(file.light, "  ");
  const dark = declarations(file.dark, "  ");
  const darkInMedia = declarations(file.dark, "    ");
  return [
    "/* The organisation's theme (ORGANISATION_THEME_FILE), over Primer's colours. */",
    'html[data-color-mode="light"][data-light-theme="light"],',
    'html[data-color-mode="auto"][data-light-theme="light"],',
    'html [data-color-mode="light"][data-light-theme="light"] {',
    light,
    "}",
    'html[data-color-mode="dark"][data-dark-theme="dark"],',
    'html [data-color-mode="dark"][data-dark-theme="dark"] {',
    dark,
    "}",
    "@media (prefers-color-scheme: dark) {",
    '  html[data-color-mode][data-color-mode="auto"][data-dark-theme="dark"] {',
    darkInMedia,
    "  }",
    "}",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n")
    .concat("\n");
}

// What the dashboard gets when no theme is set.
export const NO_THEME_CSS =
  "/* No organisation theme is set: Primer's own colours. */\n";

export const versionOf = (css: string) =>
  createHash("sha256").update(css).digest("hex").slice(0, 12);

// Reads and checks the theme file. Problems are ConfigErrors naming the
// setting, so a bad theme stops the API at startup like any bad setting.
export function readTheme(path: string): Theme {
  let text: string;
  try {
    const stats = statSync(path);
    if (!stats.isFile()) throw new Error("not a file");
    if (stats.size > THEME_MAX_BYTES) {
      throw new ConfigError([`${SETTING} must be at most 16 KiB`]);
    }
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError([`${SETTING} can't be read`]);
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ConfigError([`${SETTING} must be JSON`]);
  }
  const parsed = ThemeFile.safeParse(json);
  if (!parsed.success) throw new ConfigError(problemsWith(parsed.error));

  const css = themeCss(parsed.data);
  return {
    css,
    version: versionOf(css),
    colours: {
      light: lowered(parsed.data.light),
      dark: lowered(parsed.data.dark),
    },
  };
}

// One set of colours with each in lower case, in the order THEME_COLOURS
// has them.
const lowered = (colours: ThemeFile["light"]): ThemeFile["light"] =>
  Object.fromEntries(
    THEME_COLOURS.flatMap((name) => {
      const colour = colours[name];
      return colour === undefined ? [] : [[name, colour.toLowerCase()]];
    }),
  );

export const loadTheme = (file: string | null): Theme | null =>
  file === null ? null : readTheme(file);
