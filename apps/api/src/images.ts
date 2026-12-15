import {
  IMAGE_LIMITS,
  type ImageKind,
  type SiteSetup,
  type UploadedImage,
  imagePath,
} from "@nextreception/contract";
import sharp from "sharp";
import type { DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import { publishedSetup } from "./publish.js";

// Images an admin uploads for the kiosk (Luke, 15 Dec): a courier's logo
// and a delivery's directions photo. As with visitors' photos (photos.ts),
// nothing in the upload is trusted: it's checked for size before it's
// decoded, and for its format and pixels from its header before its pixels
// are, then re-encoded from the pixels alone, so no metadata survives (a
// phone photo's location included). What's kept is the re-encoding, in the
// database (Luke, 15 Dec), so the nightly backup has it.

// A day after it's uploaded, an image nothing uses is deleted: one
// uploaded in the button editor and never saved, or replaced since.
export const UNUSED_IMAGE_MS = 24 * 60 * 60 * 1000;

const refused = (rule: string, message: string) =>
  new HttpError("bad_request", message, [{ path: "data", rule }]);

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

// The upload as bytes, refused if it isn't base64 or is too large (judged
// from its length, before decoding).
function decode(base64: string): Buffer {
  if (base64.length > Math.ceil(IMAGE_LIMITS.maxBytes / 3) * 4) {
    throw refused(
      "image_too_large",
      "The image is too large. Choose one under 8 MB.",
    );
  }
  if (base64.length % 4 !== 0 || !BASE64.test(base64)) {
    throw refused("image_unreadable", "The image couldn't be read.");
  }
  return Buffer.from(base64, "base64");
}

const NOT_AN_IMAGE = "Choose a PNG, JPEG or WebP image.";

export interface ReencodedImage {
  data: Buffer;
  mimeType: "image/png" | "image/jpeg";
  width: number;
  height: number;
}

// An upload re-encoded: turned upright as its EXIF orientation says,
// fitted within its kind's longest side, with no metadata. A logo is kept
// as PNG, keeping its transparency; a photo as JPEG.
export async function reencodeImage(
  kind: ImageKind,
  base64: string,
): Promise<ReencodedImage> {
  const input = decode(base64);
  const image = sharp(input, {
    limitInputPixels: IMAGE_LIMITS.maxPixels,
    // Truncated or corrupt data is refused, not patched over.
    failOn: "error",
    // Only the first frame of an animated WebP.
    animated: false,
  });
  const tooManyPixels = () =>
    refused("image_too_many_pixels", "The image has too many pixels.");
  let format: string | undefined;
  let pixels: number;
  try {
    // Reads the header only.
    const metadata = await image.metadata();
    format = metadata.format;
    pixels = metadata.width * metadata.height;
  } catch (error) {
    if (error instanceof Error && /pixel limit/i.test(error.message)) {
      throw tooManyPixels();
    }
    throw refused("image_not_supported", NOT_AN_IMAGE);
  }
  if (format !== "png" && format !== "jpeg" && format !== "webp") {
    throw refused("image_not_supported", NOT_AN_IMAGE);
  }
  if (pixels > IMAGE_LIMITS.maxPixels) throw tooManyPixels();

  const side =
    kind === "COURIER_LOGO"
      ? IMAGE_LIMITS.logoLongestSide
      : IMAGE_LIMITS.photoLongestSide;
  try {
    // sharp writes no metadata unless asked to (withMetadata and the like).
    const fitted = image.rotate().resize({
      width: side,
      height: side,
      fit: "inside",
      withoutEnlargement: true,
    });
    const { data, info } = await (
      kind === "COURIER_LOGO"
        ? fitted.png({ compressionLevel: 9 })
        : fitted.flatten({ background: "#ffffff" }).jpeg({ quality: 82 })
    ).toBuffer({ resolveWithObject: true });
    return {
      data,
      mimeType: kind === "COURIER_LOGO" ? "image/png" : "image/jpeg",
      width: info.width,
      height: info.height,
    };
  } catch {
    throw refused("image_unreadable", "The image couldn't be read.");
  }
}

// Keeps an upload's re-encoding, and clears out any image nothing has
// used for a day.
export async function storeImage(
  db: DatabaseClient,
  kind: ImageKind,
  base64: string,
  now = new Date(),
): Promise<UploadedImage> {
  const image = await reencodeImage(kind, base64);
  const row = await db.image.create({
    data: {
      kind,
      mimeType: image.mimeType,
      data: new Uint8Array(image.data),
      width: image.width,
      height: image.height,
      createdAt: now,
    },
    select: { id: true },
  });
  await deleteUnusedImages(db, now);
  return {
    id: row.id,
    kind,
    url: imagePath(row.id),
    width: image.width,
    height: image.height,
  };
}

// An image's bytes and type, or null if there's none with that id.
export async function readImage(
  db: DatabaseClient,
  id: number,
): Promise<{ mimeType: string; data: Uint8Array } | null> {
  return db.image.findUnique({
    where: { id },
    select: { mimeType: true, data: true },
  });
}

// The images a published setup names, which its kiosks may still show
// and Discard would put back.
export function imagesInSetup(setup: SiteSetup): number[] {
  const ids: number[] = [];
  for (const button of setup.buttons) {
    if (typeof button.directionsImageId === "number") {
      ids.push(button.directionsImageId);
    }
    for (const courier of button.couriers) {
      if (typeof courier.logoImageId === "number")
        ids.push(courier.logoImageId);
    }
  }
  return ids;
}

// Deletes the images uploaded over a day ago that no button, courier or
// published setup uses. Returns how many.
export async function deleteUnusedImages(
  db: DatabaseClient,
  now = new Date(),
): Promise<number> {
  const kept = new Set<number>();
  for (const { siteId } of await db.publishedSiteSetup.findMany({
    select: { siteId: true },
  })) {
    const published = await publishedSetup(db, siteId);
    if (published !== null) {
      for (const id of imagesInSetup(published.setup)) kept.add(id);
    }
  }
  const { count } = await db.image.deleteMany({
    where: {
      createdAt: { lt: new Date(now.getTime() - UNUSED_IMAGE_MS) },
      id: { notIn: [...kept] },
      couriers: { none: {} },
      buttons: { none: {} },
    },
  });
  return count;
}

// The images a button names that it can't have: one there's no image with
// (deleted as unused, or from another server's setup file), or one of the
// wrong kind. Paths are the button's own.
export async function imageProblems(
  client: DatabaseClient,
  button: {
    directionsImageId?: number | null | undefined;
    couriers: readonly { logoImageId?: number | null | undefined }[];
  },
): Promise<{ path: (string | number)[]; rule: string; sentence: string }[]> {
  const wanted: { path: (string | number)[]; id: number; kind: ImageKind }[] =
    [];
  if (typeof button.directionsImageId === "number") {
    wanted.push({
      path: ["directionsImageId"],
      id: button.directionsImageId,
      kind: "DIRECTIONS_PHOTO",
    });
  }
  button.couriers.forEach((courier, i) => {
    if (typeof courier.logoImageId === "number") {
      wanted.push({
        path: ["couriers", i, "logoImageId"],
        id: courier.logoImageId,
        kind: "COURIER_LOGO",
      });
    }
  });
  if (wanted.length === 0) return [];
  const kinds = new Map(
    (
      await client.image.findMany({
        where: { id: { in: wanted.map((w) => w.id) } },
        select: { id: true, kind: true },
      })
    ).map((image) => [image.id, image.kind]),
  );
  return wanted.flatMap(({ path, id, kind }) => {
    const found = kinds.get(id);
    if (found === undefined) {
      return [
        {
          path,
          rule: "image_not_found",
          sentence: "This image isn't on the server any more. Upload it again.",
        },
      ];
    }
    return found === kind
      ? []
      : [
          {
            path,
            rule: "image_wrong_kind",
            sentence:
              kind === "COURIER_LOGO"
                ? "This image was uploaded as a directions photo, not a logo."
                : "This image was uploaded as a courier's logo, not a photo.",
          },
        ];
  });
}
