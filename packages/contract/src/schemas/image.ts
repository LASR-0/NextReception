import { z } from "zod";

// Images an admin uploads for the kiosk (Luke, 15 Dec, reopening D44 for
// these two): a courier's logo on its tile, and a photo with a delivery
// button's directions. Sent as base64 in JSON, as the kiosk sends a photo
// (D63), so the API's body rules stay as they are. The API keeps its own
// re-encoding, never the file sent, and an image never changes: a new one
// is a new upload. One that nothing uses is deleted a day later.

export const ImageKind = z
  .enum(["COURIER_LOGO", "DIRECTIONS_PHOTO"])
  .meta({ id: "ImageKind" });
export type ImageKind = z.infer<typeof ImageKind>;

export const IMAGE_LIMITS = {
  // The file as chosen: a phone's photo fits.
  maxBytes: 8 * 1024 * 1024,
  // Width times height, checked from the file's header before its pixels
  // are decoded.
  maxPixels: 50_000_000,
  // What's kept, on its longer side: a logo as PNG (keeping transparency),
  // a photo as JPEG.
  logoLongestSide: 512,
  photoLongestSide: 1600,
} as const;

// The formats taken: what browsers and phones make, and sharp reads.
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

// The upload's body limit: the file in base64, with room for the rest.
export const IMAGE_UPLOAD_BODY_LIMIT_BYTES =
  Math.ceil(IMAGE_LIMITS.maxBytes / 3) * 4 + 1024;

// POST /api/images.
export const UploadImageRequest = z
  .strictObject({
    kind: ImageKind,
    data: z
      .string()
      .min(1)
      .describe(
        "The PNG, JPEG or WebP file, base64 with the standard alphabet and padding",
      ),
  })
  .meta({ id: "UploadImageRequest" });
export type UploadImageRequest = z.infer<typeof UploadImageRequest>;

export const UploadedImage = z
  .object({
    id: z
      .number()
      .int()
      .describe(
        "To save with a courier (logoImageId) or button (directionsImageId)",
      ),
    kind: ImageKind,
    url: z.string().startsWith("/").describe("Where the dashboard fetches it"),
    width: z.number().int(),
    height: z.number().int(),
  })
  .meta({ id: "UploadedImage" });
export type UploadedImage = z.infer<typeof UploadedImage>;

// Where the dashboard fetches an image, and where a kiosk does: the same
// image by either route.
export const imagePath = (id: number) => `/api/images/${String(id)}`;
export const kioskImagePath = (id: number) => `/api/kiosk/images/${String(id)}`;
