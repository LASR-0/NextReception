import { randomUUID } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { ConfigError } from "./config.js";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import { readNumberSetting } from "./settings.js";

// Visitors' photos (brief 3, E1; architecture decision 2, D44). A photo
// arrives from the kiosk as a JPEG, base64 in the sign-in request (D63).
// Nothing in it is trusted: it's checked for size before it's decoded and
// for pixels from its header before its pixels are, then re-encoded from
// the pixels alone, so no metadata survives (location included) and
// nothing hidden in the file is kept. The result goes in FILES_DIR under a
// random name, readable only by the API's user, and is never served as a
// static file. Not backed up (D75): a missing file counts as expired.

export const PHOTO_LIMITS = {
  // The JPEG as sent. The kiosk sends one at most 1600 px on its longer side
  // (lead 5), a few hundred KB.
  maxBytes: 4 * 1024 * 1024,
  // Width times height, checked from the header and again while decoding.
  // A full 12-megapixel camera photo still fits; a pixel bomb doesn't.
  maxPixels: 16_000_000,
  // What's kept: at most this on the longer side (lead 5).
  longestSide: 800,
  quality: 80,
} as const;

export const PHOTO_MIME_TYPE = "image/jpeg";

// A photo refused, naming the field it came in and why.
const refused = (path: string, rule: string, message: string) =>
  new HttpError("bad_request", message, [{ path, rule }]);

// Base64 as the kiosk sends it, standard alphabet with padding. Checked
// before decoding, since Buffer.from() skips characters it doesn't know.
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

// A base64 photo as raw bytes, refused if it's not base64 or decodes to
// more than the limit (judged from its length, before decoding).
export function decodePhoto(base64: string, path: string): Buffer {
  if (base64.length > Math.ceil(PHOTO_LIMITS.maxBytes / 3) * 4) {
    throw refused(path, "photo_too_large", "The photo is too large.");
  }
  if (base64.length % 4 !== 0 || !BASE64.test(base64)) {
    throw refused(path, "photo_not_base64", "The photo couldn't be read.");
  }
  return Buffer.from(base64, "base64");
}

// A JPEG re-encoded from its pixels alone: turned upright as its EXIF
// orientation says, fitted within the longest side, with no metadata.
// Refuses anything that isn't a JPEG, is too large or has too many pixels,
// without decoding its pixels.
export async function reencodePhoto(
  input: Buffer,
  path: string,
): Promise<Buffer> {
  if (input.length > PHOTO_LIMITS.maxBytes) {
    throw refused(path, "photo_too_large", "The photo is too large.");
  }
  // A JPEG starts with a start-of-image marker and another marker.
  if (
    input.length < 4 ||
    input[0] !== 0xff ||
    input[1] !== 0xd8 ||
    input[2] !== 0xff
  ) {
    throw refused(path, "photo_not_jpeg", "The photo must be a JPEG.");
  }

  const image = sharp(input, {
    limitInputPixels: PHOTO_LIMITS.maxPixels,
    // Truncated or corrupt data is refused, not patched over.
    failOn: "error",
    sequentialRead: true,
  });
  const tooManyPixels = () =>
    refused(path, "photo_too_many_pixels", "The photo has too many pixels.");
  let width: number;
  let height: number;
  try {
    // Reads the header only. sharp applies the pixel limit here already.
    const metadata = await image.metadata();
    if (metadata.format !== "jpeg") throw new Error("not a JPEG");
    width = metadata.width;
    height = metadata.height;
  } catch (error) {
    if (error instanceof Error && /pixel limit/i.test(error.message)) {
      throw tooManyPixels();
    }
    throw refused(path, "photo_not_jpeg", "The photo must be a JPEG.");
  }
  // In case sharp ever stops checking at the header.
  if (width * height > PHOTO_LIMITS.maxPixels) throw tooManyPixels();

  try {
    // sharp writes no metadata unless asked to (withMetadata and the like).
    return await image
      .rotate()
      .resize({
        width: PHOTO_LIMITS.longestSide,
        height: PHOTO_LIMITS.longestSide,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: PHOTO_LIMITS.quality })
      .toBuffer();
  } catch {
    throw refused(path, "photo_unreadable", "The photo couldn't be read.");
  }
}

// At startup: the files folder must be a folder the API can write.
export function checkFilesDir(dir: string): void {
  try {
    if (!statSync(dir).isDirectory()) throw new Error("not a folder");
    accessSync(dir, constants.W_OK);
  } catch {
    throw new ConfigError(["FILES_DIR must be a folder the API can write"]);
  }
}

// Writes a re-encoded photo under a new random name, readable only by the
// API's user, and never over an existing file. Returns the name.
export async function writePhotoFile(
  filesDir: string,
  jpeg: Buffer,
): Promise<string> {
  const name = `${randomUUID()}.jpg`;
  await writeFile(join(filesDir, name), jpeg, { mode: 0o600, flag: "wx" });
  return name;
}

// Deletes a photo's file; one already gone is fine.
export async function removePhotoFile(
  filesDir: string,
  name: string,
): Promise<void> {
  try {
    await unlink(join(filesDir, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Runs `work` in a transaction with a re-encoded photo stored: its file is
// written first, then its StoredFile row is made in the same transaction
// as `work`, with the photo's retention (D64), and `work` gets its id. If
// the transaction fails, for a refused sign-in say, the file is deleted,
// so it leaves nothing behind. With no photo, `work` gets null.
export async function withStoredPhoto<T>(
  db: Database,
  filesDir: string,
  jpeg: Buffer | null,
  work: (
    tx: Prisma.TransactionClient,
    photoFileId: number | null,
  ) => Promise<T>,
  now = new Date(),
): Promise<T> {
  if (jpeg === null) return db.$transaction((tx) => work(tx, null));

  const days = await readNumberSetting(db, "PHOTO_RETENTION_DAYS");
  const name = await writePhotoFile(filesDir, jpeg);
  try {
    return await db.$transaction(async (tx) => {
      const file = await tx.storedFile.create({
        data: {
          kind: "VISITOR_PHOTO",
          path: name,
          mimeType: PHOTO_MIME_TYPE,
          bytes: jpeg.length,
          createdAt: now,
          deleteAfter: new Date(now.getTime() + days * 86_400_000),
        },
      });
      return work(tx, file.id);
    });
  } catch (error) {
    await removePhotoFile(filesDir, name);
    throw error;
  }
}

// A stored photo while it's kept (D64, D75): its row still short of its
// deleteAfter and its file still there. Null otherwise, which the kiosk
// calls expired: past its time but not yet deleted by brief 7's job, or
// lost with a restore, as photos aren't backed up.
export async function keptPhoto(
  client: DatabaseClient,
  filesDir: string,
  fileId: number | null,
  now = new Date(),
): Promise<{ id: number; jpeg: Buffer } | null> {
  if (fileId === null) return null;
  const file = await client.storedFile.findUnique({
    where: { id: fileId },
    select: { kind: true, path: true, deleteAfter: true },
  });
  if (
    file?.kind !== "VISITOR_PHOTO" ||
    (file.deleteAfter !== null && file.deleteAfter.getTime() <= now.getTime())
  ) {
    return null;
  }
  try {
    return { id: fileId, jpeg: await readFile(join(filesDir, file.path)) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
