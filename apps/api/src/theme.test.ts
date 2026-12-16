import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { ConfigError } from "./config.js";
import {
  THEME_COLOURS,
  THEME_MAX_BYTES,
  loadTheme,
  readTheme,
  themeCss,
} from "./theme.js";

// The organisation's theme file (brief 5, A4; D108). Every colour is
// invented.

const dir = mkdtempSync(join(tmpdir(), "nextreception-theme-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let files = 0;
function fileWith(contents: unknown) {
  files += 1;
  const path = join(dir, `theme-${String(files)}.json`);
  writeFileSync(
    path,
    typeof contents === "string" ? contents : JSON.stringify(contents),
  );
  return path;
}

function problemsReading(path: string): string[] {
  try {
    readTheme(path);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error("expected the theme to be refused");
}

const purple = {
  light: {
    "fgColor-accent": "#7A3E9D",
    "bgColor-accent-emphasis": "#7a3e9d",
    "bgColor-accent-muted": "#f3e8fa",
    "borderColor-accent-emphasis": "#7a3e9d",
    "button-primary-bgColor-rest": "#7a3e9d",
    "button-primary-bgColor-hover": "#6a3389",
    "button-primary-bgColor-active": "#5b2d76",
    "button-primary-bgColor-disabled": "#c9a8dc",
  },
  dark: {
    "fgColor-accent": "#c08ee0",
    "bgColor-accent-emphasis": "#7a3e9d",
    "bgColor-accent-muted": "#7a3e9d33",
    "borderColor-accent-emphasis": "#c08ee0",
    "button-primary-bgColor-rest": "#7a3e9d",
    "button-primary-bgColor-hover": "#6a3389",
    "button-primary-bgColor-active": "#5b2d76",
    "button-primary-bgColor-disabled": "#c9a8dc",
  },
};

test("gives the kiosk the same colours, lower-cased (D120)", () => {
  const { colours } = readTheme(
    fileWith({
      light: { "fgColor-accent": "#7A3E9D" },
      dark: { "button-primary-bgColor-rest": "#7a3e9d" },
    }),
  );
  expect(colours).toEqual({
    light: { "fgColor-accent": "#7a3e9d" },
    dark: { "button-primary-bgColor-rest": "#7a3e9d" },
  });
});

describe("the stylesheet", () => {
  test("gives each colour for light, for dark, and for dark from the system setting", () => {
    expect(themeCss(purple)).toBe(
      [
        "/* The organisation's theme (ORGANISATION_THEME_FILE), over Primer's colours. */",
        'html[data-color-mode="light"][data-light-theme="light"],',
        'html[data-color-mode="auto"][data-light-theme="light"],',
        'html [data-color-mode="light"][data-light-theme="light"] {',
        "  --fgColor-accent: #7a3e9d;",
        "  --bgColor-accent-emphasis: #7a3e9d;",
        "  --bgColor-accent-muted: #f3e8fa;",
        "  --borderColor-accent-emphasis: #7a3e9d;",
        "  --button-primary-bgColor-rest: #7a3e9d;",
        "  --button-primary-bgColor-hover: #6a3389;",
        "  --button-primary-bgColor-active: #5b2d76;",
        "  --button-primary-bgColor-disabled: #c9a8dc;",
        "}",
        'html[data-color-mode="dark"][data-dark-theme="dark"],',
        'html [data-color-mode="dark"][data-dark-theme="dark"] {',
        "  --fgColor-accent: #c08ee0;",
        "  --bgColor-accent-emphasis: #7a3e9d;",
        "  --bgColor-accent-muted: #7a3e9d33;",
        "  --borderColor-accent-emphasis: #c08ee0;",
        "  --button-primary-bgColor-rest: #7a3e9d;",
        "  --button-primary-bgColor-hover: #6a3389;",
        "  --button-primary-bgColor-active: #5b2d76;",
        "  --button-primary-bgColor-disabled: #c9a8dc;",
        "}",
        "@media (prefers-color-scheme: dark) {",
        '  html[data-color-mode][data-color-mode="auto"][data-dark-theme="dark"] {',
        "    --fgColor-accent: #c08ee0;",
        "    --bgColor-accent-emphasis: #7a3e9d;",
        "    --bgColor-accent-muted: #7a3e9d33;",
        "    --borderColor-accent-emphasis: #c08ee0;",
        "    --button-primary-bgColor-rest: #7a3e9d;",
        "    --button-primary-bgColor-hover: #6a3389;",
        "    --button-primary-bgColor-active: #5b2d76;",
        "    --button-primary-bgColor-disabled: #c9a8dc;",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  test("leaves out the colours a theme doesn't give, so Primer's stay", () => {
    const css = themeCss({
      light: { "fgColor-accent": "#7a3e9d" },
      dark: {},
    });
    expect(css).toContain("  --fgColor-accent: #7a3e9d;\n}");
    expect(css).not.toContain("button-primary");
    expect(css.match(/--/g)).toHaveLength(1);
  });

  test("names only Primer variables that exist in @primer/primitives", async () => {
    const { readFile } = await import("node:fs/promises");
    const { createRequire } = await import("node:module");
    // The dashboard depends on the primitives; the API doesn't.
    const require = createRequire(
      new URL("../../dashboard/package.json", import.meta.url),
    );
    for (const theme of ["light", "dark"]) {
      const primer = await readFile(
        require.resolve(
          `@primer/primitives/dist/css/functional/themes/${theme}.css`,
        ),
        "utf8",
      );
      for (const name of THEME_COLOURS) {
        expect(primer).toContain(`--${name}:`);
      }
    }
  });
});

describe("reading the file", () => {
  test("reads a theme, with a version that follows its colours", () => {
    const theme = readTheme(fileWith(purple));
    expect(theme.css).toBe(themeCss(purple));
    expect(theme.version).toMatch(/^[0-9a-f]{12}$/);

    const other = readTheme(
      fileWith({ ...purple, light: { "fgColor-accent": "#336699" } }),
    );
    expect(other.version).not.toBe(theme.version);
    expect(readTheme(fileWith(purple)).version).toBe(theme.version);
  });

  test("takes hex colours of 3, 4, 6 or 8 digits", () => {
    for (const colour of ["#abc", "#abcd", "#aabbcc", "#aabbcc80"]) {
      expect(() =>
        readTheme(fileWith({ light: { "fgColor-accent": colour }, dark: {} })),
      ).not.toThrow();
    }
  });

  test("refuses anything but a hex colour, so no CSS of its own gets in", () => {
    for (const colour of [
      "purple",
      "rgb(1, 2, 3)",
      "#12345",
      "#7a3e9d; } body { display: none",
      "var(--fgColor-danger)",
      "",
    ]) {
      expect(
        problemsReading(
          fileWith({ light: { "fgColor-accent": colour }, dark: {} }),
        ),
      ).toEqual([
        "ORGANISATION_THEME_FILE's light.fgColor-accent must be a colour in hex, like #0969da",
      ]);
    }
    expect(
      problemsReading(fileWith({ light: {}, dark: { "fgColor-accent": 7 } })),
    ).toEqual([
      "ORGANISATION_THEME_FILE's dark.fgColor-accent must be a colour in hex, like #0969da",
    ]);
  });

  test("refuses a colour a theme can't change, naming those it can", () => {
    expect(
      problemsReading(
        fileWith({ light: { "fgColor-danger": "#7a3e9d" }, dark: {} }),
      ),
    ).toEqual([
      `ORGANISATION_THEME_FILE's light names fgColor-danger, which a theme can't change (it can change ${THEME_COLOURS.join(", ")})`,
    ]);
  });

  test("needs light and dark, and nothing else", () => {
    expect(problemsReading(fileWith({ light: {} }))).toEqual([
      'ORGANISATION_THEME_FILE must have "light" and "dark", each a set of colours',
    ]);
    expect(problemsReading(fileWith({ light: {}, dark: [] }))).toEqual([
      'ORGANISATION_THEME_FILE must have "light" and "dark", each a set of colours',
    ]);
    expect(problemsReading(fileWith({ light: {}, dark: {}, dim: {} }))).toEqual(
      ['ORGANISATION_THEME_FILE may only have "light" and "dark", not dim'],
    );
    expect(problemsReading(fileWith([]))).toEqual([
      'ORGANISATION_THEME_FILE must have "light" and "dark", each a set of colours',
    ]);
  });

  test("lists every problem at once", () => {
    expect(
      problemsReading(
        fileWith({
          light: { "fgColor-accent": "red", "fgColor-danger": "#000" },
          dark: { "fgColor-accent": "blue" },
        }),
      ),
    ).toHaveLength(3);
  });

  test("refuses a file that isn't JSON, is too big, or can't be read", () => {
    expect(problemsReading(fileWith("{ light: "))).toEqual([
      "ORGANISATION_THEME_FILE must be JSON",
    ]);
    expect(problemsReading(fileWith(" ".repeat(THEME_MAX_BYTES + 1)))).toEqual([
      "ORGANISATION_THEME_FILE must be at most 16 KiB",
    ]);
    expect(problemsReading(join(dir, "missing.json"))).toEqual([
      "ORGANISATION_THEME_FILE can't be read",
    ]);
    const folder = join(dir, "a-folder");
    mkdirSync(folder);
    expect(problemsReading(folder)).toEqual([
      "ORGANISATION_THEME_FILE can't be read",
    ]);
  });

  test("gives no theme when the setting is unset", () => {
    expect(loadTheme(null)).toBeNull();
  });
});
