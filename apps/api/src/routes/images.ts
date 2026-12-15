import {
  IMAGE_UPLOAD_BODY_LIMIT_BYTES,
  UploadImageRequest,
  UploadedImage,
} from "@nextreception/contract";
import express, { type Response, Router } from "express";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAdmin } from "../identity.js";
import { readImage, storeImage } from "../images.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { pathId } from "./path-id.js";

// Images an admin uploads for the kiosk (Luke, 15 Dec): a courier's logo,
// a delivery's directions photo. Uploaded on their own, then saved with a
// button by id, as the button editor saves the whole button at once.

export const NO_IMAGE = "There's no image with that id.";

// An image as stored: it never changes, so the browser or iPad keeps it.
export function sendImage(
  res: Response,
  image: { mimeType: string; data: Uint8Array },
): void {
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.type(image.mimeType).send(Buffer.from(image.data));
}

export function imageRoutes(
  db: Database,
  now: () => Date = () => new Date(),
): Router {
  const router = Router();

  // Its body may hold a phone's photo, so it's read here, once the admin
  // check has let the request through, with a larger limit than the
  // API's own; app.ts leaves this route's body to it.
  router.post(
    "/images",
    requireAdmin(),
    express.json({ limit: IMAGE_UPLOAD_BODY_LIMIT_BYTES, inflate: false }),
    async (req, res) => {
      const { kind, data } = parseBody(UploadImageRequest, req.body);
      sendValid(
        res,
        UploadedImage,
        await storeImage(db, kind, data, now()),
        201,
      );
    },
  );

  router.get("/images/:id", requireAdmin(), async (req, res) => {
    const image = await readImage(db, pathId(req, NO_IMAGE));
    if (image === null) throw new HttpError("not_found", NO_IMAGE);
    sendImage(res, image);
  });

  return router;
}
