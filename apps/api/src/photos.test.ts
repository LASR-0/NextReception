import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ConfigError } from "./config.js";
import type { Database } from "./db.js";
import { HttpError } from "./errors.js";
import { createLogger } from "./logger.js";
import {
  PHOTO_LIMITS,
  checkFilesDir,
  decodePhoto,
  reencodePhoto,
  withStoredPhoto,
} from "./photos.js";
import { seedSettings } from "./settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "./test-support/database.js";

// The photo pipeline (brief 3, E1). Every image is made here.

const camera = (width = 1600, height = 1200) =>
  sharp({
    create: { width, height, channels: 3, background: "#c86432" },
  });

// A photo as a phone might send it: a location in its EXIF (GPS), a
// camera's make, and an address in its XMP.
const withLocation = () =>
  camera()
    .jpeg()
    .withExif({
      IFD0: { Make: "Example Camera", Copyright: "Example Owner" },
      IFD3: {
        GPSLatitudeRef: "S",
        GPSLatitude: "27/1 28/1 0/1",
        GPSLongitudeRef: "E",
        GPSLongitude: "153/1 1/1 0/1",
      },
    })
    .withXmp(
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/" Iptc4xmpCore:Location="1 Example Street"/></rdf:RDF></x:xmpmeta>',
    )
    .toBuffer();

// The problem a refusal names.
async function refusal(promise: Promise<unknown>) {
  const error: unknown = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof HttpError)) throw new Error("expected a refusal");
  expect(error.status).toBe(400);
  return error.details?.[0];
}

describe("reencodePhoto", () => {
  test("drops every piece of metadata, the location included, and resizes", async () => {
    const input = await withLocation();
    const before = await sharp(input).metadata();
    expect(before.exif).toBeDefined();
    expect(before.xmp).toBeDefined();

    const output = await reencodePhoto(input, "photo");
    const after = await sharp(output).metadata();
    expect(after).toMatchObject({ format: "jpeg", width: 800, height: 600 });
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.icc).toBeUndefined();
    const text = output.toString("latin1");
    for (const hidden of ["Example", "GPS", "Street", "xmpmeta"]) {
      expect(text).not.toContain(hidden);
    }
  });

  test("turns a photo upright as its orientation says, then drops it", async () => {
    // Taken sideways: stored 1600 x 1200, to be shown turned a quarter.
    const sideways = await camera()
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const output = await reencodePhoto(sideways, "photo");
    const after = await sharp(output).metadata();
    expect([after.width, after.height]).toEqual([600, 800]);
    expect(after.orientation).toBeUndefined();
  });

  test("never enlarges a small photo", async () => {
    const small = await camera(320, 240).jpeg().toBuffer();
    const after = await sharp(await reencodePhoto(small, "photo")).metadata();
    expect([after.width, after.height]).toEqual([320, 240]);
  });

  test("refuses anything that isn't a JPEG", async () => {
    const png = await camera(10, 10).png().toBuffer();
    expect(await refusal(reencodePhoto(png, "fields.3"))).toEqual({
      path: "fields.3",
      rule: "photo_not_jpeg",
    });
    expect(
      await refusal(reencodePhoto(Buffer.from("hello"), "photo")),
    ).toMatchObject({ rule: "photo_not_jpeg" });
    // A JPEG's first bytes, then nothing a decoder can use.
    const fake = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(200, 7),
    ]);
    expect(await refusal(reencodePhoto(fake, "photo"))).toMatchObject({
      rule: expect.stringMatching(/^photo_(not_jpeg|unreadable)$/) as unknown,
    });
  });

  test("refuses a JPEG cut short", async () => {
    const whole = await camera().jpeg().toBuffer();
    const cut = whole.subarray(0, Math.floor(whole.length / 2));
    expect(await refusal(reencodePhoto(cut, "photo"))).toMatchObject({
      rule: "photo_unreadable",
    });
  });

  test("refuses a file over the size limit before looking inside it", async () => {
    const huge = Buffer.alloc(PHOTO_LIMITS.maxBytes + 1);
    huge.set([0xff, 0xd8, 0xff]);
    expect(await refusal(reencodePhoto(huge, "photo"))).toMatchObject({
      rule: "photo_too_large",
    });
  });

  test("refuses a pixel bomb from its header, without decoding it", async () => {
    // A tiny JPEG whose frame header claims 10000 x 10000 pixels.
    const bomb = Buffer.from(await camera(16, 16).jpeg().toBuffer());
    const frame = bomb.indexOf(Buffer.from([0xff, 0xc0]));
    expect(frame).toBeGreaterThan(0);
    bomb.writeUInt16BE(10_000, frame + 5);
    bomb.writeUInt16BE(10_000, frame + 7);
    const started = performance.now();
    expect(await refusal(reencodePhoto(bomb, "photo"))).toMatchObject({
      rule: "photo_too_many_pixels",
    });
    // 100 million pixels decoded would take far longer than this.
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("decodePhoto", () => {
  test("decodes base64", async () => {
    const jpeg = await camera(10, 10).jpeg().toBuffer();
    expect(decodePhoto(jpeg.toString("base64"), "photo")).toEqual(jpeg);
  });

  test.each([
    ["characters base64 doesn't have", "abc$"],
    ["a length that isn't a multiple of 4", "abcde"],
    ["base64url's alphabet", "ab-_"],
    ["a line break", "abcd\nabcd"],
  ])("refuses %s", (_case, text) => {
    expect(() => decodePhoto(text, "photo")).toThrow(HttpError);
  });

  test("refuses one too long to be within the limit, from its length", () => {
    const tooLong = "A".repeat(Math.ceil(PHOTO_LIMITS.maxBytes / 3) * 4 + 4);
    try {
      decodePhoto(tooLong, "photo");
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as HttpError).details).toEqual([
        { path: "photo", rule: "photo_too_large" },
      ]);
    }
  });
});

describe("storing photos", () => {
  let testDb: TestDatabase;
  let db: Database;
  const dirs: string[] = [];
  const newDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "nextreception-files-"));
    dirs.push(dir);
    return dir;
  };

  beforeAll(async () => {
    testDb = await migratedDatabase();
    db = testDb.db;
    await seedSettings(
      db,
      { EMAIL_DOMAIN: "example.org" },
      createLogger({ level: "error", write: () => undefined }),
    );
  });
  afterAll(async () => {
    await testDb.close();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("writes the file under a random name, for the API's user only, with its row and retention", async () => {
    const dir = newDir();
    const jpeg = await reencodePhoto(await withLocation(), "photo");
    const now = new Date("2026-12-08T00:00:00.000Z");
    const result = await withStoredPhoto(
      db,
      dir,
      jpeg,
      async (tx, photoFileId) => {
        expect(photoFileId).not.toBeNull();
        return tx.storedFile.findUniqueOrThrow({
          where: { id: photoFileId ?? 0 },
        });
      },
      now,
    );
    expect(result).toMatchObject({
      kind: "VISITOR_PHOTO",
      mimeType: "image/jpeg",
      bytes: jpeg.length,
      createdAt: now,
      // PHOTO_RETENTION_DAYS, 183 by default (D64).
      deleteAfter: new Date("2027-06-09T00:00:00.000Z"),
    });
    expect(result.path).toMatch(/^[0-9a-f-]{36}\.jpg$/);
    expect(readdirSync(dir)).toEqual([result.path]);
    expect(statSync(join(dir, result.path)).mode & 0o777).toBe(0o600);
  });

  test("leaves no file and no row when the work fails", async () => {
    const dir = newDir();
    const jpeg = await reencodePhoto(await camera().jpeg().toBuffer(), "photo");
    const files = await db.storedFile.count();
    await expect(
      withStoredPhoto(db, dir, jpeg, () => {
        throw new HttpError("bad_request", "Refused for the test.");
      }),
    ).rejects.toThrow("Refused for the test.");
    expect(readdirSync(dir)).toEqual([]);
    expect(await db.storedFile.count()).toBe(files);
  });

  test("runs the work with no photo, writing nothing", async () => {
    const dir = newDir();
    const files = await db.storedFile.count();
    expect(
      await withStoredPhoto(db, dir, null, (_tx, id) => Promise.resolve(id)),
    ).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    expect(await db.storedFile.count()).toBe(files);
  });
});

describe("checkFilesDir", () => {
  test("accepts a folder it can write, and nothing else", () => {
    const dir = mkdtempSync(join(tmpdir(), "nextreception-files-"));
    try {
      expect(() => {
        checkFilesDir(dir);
      }).not.toThrow();
      expect(() => {
        checkFilesDir(join(dir, "missing"));
      }).toThrow(ConfigError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
