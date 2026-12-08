import { Organisation } from "@nextreception/contract";
import { type NextFunction, type Response, Router } from "express";
import type { Branding } from "../branding.js";
import { HttpError } from "../errors.js";
import { sendValid } from "../respond.js";

const LOGO_PATH = "/api/organisation/logo";
const KIOSK_LOGO_PATH = "/api/kiosk/logo";

// Where the logo is served, with its version, so it can be cached for long
// without a new one being missed; null when none is set.
export function logoUrl(logo: Branding["logo"]): string | null {
  return logo === null ? null : `${LOGO_PATH}?v=${logo.version}`;
}

// The same for the kiosk, which has its own route behind its device token.
export function kioskLogoUrl(logo: Branding["logo"]): string | null {
  return logo === null ? null : `${KIOSK_LOGO_PATH}?v=${logo.version}`;
}

// Sends the logo, or a 404 when none is set. It replaces the no-store every
// other response gets: the logo isn't personal, and its URL changes when it
// does. The content security policy (default-src 'none') still applies, so
// an SVG opened on its own can't run scripts.
export function sendLogo(
  logo: Branding["logo"],
  res: Response,
  next: NextFunction,
): void {
  if (logo === null) {
    next(new HttpError("not_found", "No logo is set."));
    return;
  }
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.type(logo.contentType).send(logo.bytes);
}

// The organisation's name and logo for the dashboard header. Any staff member
// may ask.
export function organisationRoutes({ name, logo }: Branding): Router {
  const router = Router();

  router.get("/organisation", (_req, res) => {
    sendValid(res, Organisation, { name, logoUrl: logoUrl(logo) });
  });

  router.get("/organisation/logo", (_req, res, next) => {
    sendLogo(logo, res, next);
  });

  return router;
}
