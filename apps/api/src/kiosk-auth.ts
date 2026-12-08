import type { RequestHandler, Response } from "express";
import type { DatabaseClient } from "./db.js";
import { deviceForToken } from "./devices.js";
import { HttpError } from "./errors.js";

// Who is asking, on the kiosk API (brief 3, C3): a paired iPad, by the
// token it was given at pairing, sent as `Authorization: Bearer <token>`.
// Nothing else authenticates there: the dashboard's identity headers and
// cookies count for nothing. The device's site comes from its token, never
// from the request.

export interface KioskDevice {
  id: number;
  siteId: number;
}

// A token as pairing makes them: 32 bytes, base64url without padding.
const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/;

export const NO_TOKEN = "Kiosk routes need a device token.";
export const NOT_PAIRED =
  "This iPad isn't paired. Ask an admin for a pairing code.";

// For every kiosk route but pairing: a token naming a paired device, or a
// 401. An unpaired device's token names nothing, so unpairing stops an iPad
// on its next request.
export function requireDevice(db: DatabaseClient): RequestHandler {
  return (req, res, next) => {
    const header = req.headers.authorization;
    if (header === undefined || header.trim() === "") {
      next(new HttpError("unauthenticated", NO_TOKEN));
      return;
    }
    const token = BEARER.exec(header.trim())?.[1];
    if (token === undefined) {
      next(new HttpError("unauthenticated", NOT_PAIRED));
      return;
    }
    deviceForToken(db, token).then(
      (device) => {
        if (device === null) {
          next(new HttpError("unauthenticated", NOT_PAIRED));
          return;
        }
        res.locals.device = device;
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}

// The device asking, in a route behind requireDevice. Missing means the
// route was mounted outside it: a bug, so a 500 rather than a guess.
export function deviceOf(res: Response): KioskDevice {
  const device = res.locals.device;
  if (device === undefined) {
    throw new Error("deviceOf() used on a route outside requireDevice");
  }
  return device;
}
