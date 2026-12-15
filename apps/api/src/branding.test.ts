import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  LOGO_MAX_BYTES,
  detectLogoType,
  loadBranding,
  readLogo,
} from "./branding.js";
import { ConfigError, type Config } from "./config.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x10, 0, 0, 0]),
  Buffer.from("WEBPVP8 "),
]);
const SVG = Buffer.from(
  '<?xml version="1.0"?>\n<!-- Example -->\n<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>\n',
);

const dir = mkdtempSync(join(tmpdir(), "nextreception-branding-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function fileWith(name: string, bytes: Buffer | string) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

function problemsReading(path: string): string[] {
  try {
    readLogo(path);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error("expected readLogo to fail");
}

describe("detectLogoType", () => {
  test.each([
    ["a PNG", PNG, "image/png"],
    ["a JPEG", JPEG, "image/jpeg"],
    ["a WebP", WEBP, "image/webp"],
    ["an SVG", SVG, "image/svg+xml"],
    [
      "an SVG with a byte order mark",
      Buffer.from(`\uFEFF${SVG.toString()}`),
      "image/svg+xml",
    ],
  ])("knows %s from its bytes", (_case, bytes, type) => {
    expect(detectLogoType(bytes)).toBe(type);
  });

  test.each([
    ["a GIF", Buffer.from("GIF89a")],
    ["HTML", Buffer.from("<!doctype html><html><body>Hi</body></html>")],
    ["text mentioning svg", Buffer.from("not markup <svg>")],
    ["a RIFF file that isn't WebP", Buffer.from("RIFF\x10\0\0\0WAVEfmt ")],
    ["an empty file", Buffer.alloc(0)],
  ])("refuses %s", (_case, bytes) => {
    expect(detectLogoType(bytes)).toBeNull();
  });
});

describe("readLogo", () => {
  test("reads the bytes, the type and a version from the content", () => {
    const logo = readLogo(fileWith("logo.png", PNG));
    expect(logo.bytes).toEqual(PNG);
    expect(logo.contentType).toBe("image/png");
    expect(logo.version).toMatch(/^[0-9a-f]{12}$/);
  });

  test("goes by the content, not the file name", () => {
    expect(readLogo(fileWith("logo.png.txt", SVG)).contentType).toBe(
      "image/svg+xml",
    );
  });

  test("gives a different version for different content", () => {
    const a = readLogo(fileWith("a.png", PNG)).version;
    const b = readLogo(fileWith("b.png", Buffer.concat([PNG, PNG]))).version;
    expect(a).not.toBe(b);
  });

  test("accepts a logo of exactly the size limit", () => {
    const bytes = Buffer.concat([
      PNG,
      Buffer.alloc(LOGO_MAX_BYTES - PNG.length),
    ]);
    expect(readLogo(fileWith("max.png", bytes)).bytes).toHaveLength(
      LOGO_MAX_BYTES,
    );
  });

  test("refuses a larger one", () => {
    const bytes = Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES)]);
    expect(problemsReading(fileWith("big.png", bytes))).toEqual([
      "ORGANISATION_LOGO_FILE must be at most 512 KiB",
    ]);
  });

  test("refuses a file that isn't one of the four image types", () => {
    expect(problemsReading(fileWith("logo.gif", "GIF89a"))).toEqual([
      "ORGANISATION_LOGO_FILE must be a PNG, JPEG, WebP or SVG image",
    ]);
  });

  test("refuses a missing file or a directory, without naming the path", () => {
    const missing = join(dir, "missing.png");
    const folder = join(dir, "folder.png");
    mkdirSync(folder);
    for (const path of [missing, folder]) {
      const problems = problemsReading(path);
      expect(problems).toEqual(["ORGANISATION_LOGO_FILE can't be read"]);
      expect(problems.join()).not.toContain(dir);
    }
  });
});

describe("loadBranding", () => {
  const config = {
    organisationName: "Example Org",
    organisationLogoFile: null,
    organisationThemeFile: null,
    signOutUrl: null,
  } as Config;

  test("has no logo when none is set", () => {
    expect(loadBranding(config)).toEqual({ name: "Example Org", logo: null });
  });

  test("reads the logo when one is set", () => {
    const branding = loadBranding({
      ...config,
      organisationLogoFile: fileWith("set.webp", WEBP),
      organisationThemeFile: null,
      signOutUrl: null,
    });
    expect(branding.logo?.contentType).toBe("image/webp");
  });
});
