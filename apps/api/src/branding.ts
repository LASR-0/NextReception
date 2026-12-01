import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { ConfigError, type Config } from "./config.js";

// The organisation's name and logo, which come from settings so nothing about
// a deployment is in the code. The logo file is read once at startup and kept
// in memory (it's small); replacing it takes a restart.

export interface Logo {
  bytes: Buffer;
  contentType: LogoType;
  // A short hash of the bytes, for the logo's URL, so a browser that cached
  // the old logo fetches the new one after a restart.
  version: string;
}

export interface Branding {
  name: string;
  logo: Logo | null;
}

export const LOGO_MAX_BYTES = 524_288;

export type LogoType =
  "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";

// The image type, from the file's first bytes rather than its name, so a
// file that isn't an image is never served as one.
export function detectLogoType(bytes: Buffer): LogoType | null {
  const startsWith = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);

  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
  // "RIFF", four bytes of size, then "WEBP".
  if (
    startsWith([0x52, 0x49, 0x46, 0x46]) &&
    startsWith([0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  // SVG is text: markup that opens an <svg> element near the start, after
  // any XML declaration, comments or doctype.
  const head = bytes
    .subarray(0, 4096)
    .toString("utf8")
    .replace(/^\uFEFF/, "");
  if (head.trimStart().startsWith("<") && /<svg[\s>]/i.test(head)) {
    return "image/svg+xml";
  }
  return null;
}

// Reads and checks the logo file. Problems are ConfigErrors naming the
// setting, so a bad logo stops the API at startup like any bad setting.
export function readLogo(path: string): Logo {
  const setting = "ORGANISATION_LOGO_FILE";
  let bytes: Buffer;
  try {
    const stats = statSync(path);
    if (!stats.isFile()) throw new Error("not a file");
    if (stats.size > LOGO_MAX_BYTES) {
      throw new ConfigError([`${setting} must be at most 512 KiB`]);
    }
    bytes = readFileSync(path);
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError([`${setting} can't be read`]);
  }

  const contentType = detectLogoType(bytes);
  if (contentType === null) {
    throw new ConfigError([
      `${setting} must be a PNG, JPEG, WebP or SVG image`,
    ]);
  }
  const version = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return { bytes, contentType, version };
}

export function loadBranding(config: Config): Branding {
  return {
    name: config.organisationName,
    logo:
      config.organisationLogoFile === null
        ? null
        : readLogo(config.organisationLogoFile),
  };
}
