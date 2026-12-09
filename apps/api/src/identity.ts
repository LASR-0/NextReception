import type { RequestHandler, Response } from "express";
import { z } from "zod";
import type { Config } from "./config.js";
import { HttpError } from "./errors.js";

// Who is signed in. The API authenticates nobody itself: forward auth
// (Caddy asking the SSO service) checks the session and sets the email and
// name headers, after stripping any copy the client sent. The API is only
// reachable through Caddy, so these headers are trusted and nothing else is.

export interface StaffMember {
  email: string;
  name: string | null;
  isAdmin: boolean;
  // A warden or super user (D69): sees and acts on every visit at their
  // HRT location's site.
  hasSiteRole: boolean;
}

const Email = z.email();

// A header as one trimmed string, or null when it's absent or blank.
function headerValue(value: string | string[] | undefined): string | null {
  // Node joins repeated custom headers into one string; an array only
  // arrives for a few standard headers, and is refused like any oddity.
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

// For every /api route except /api/kiosk (device tokens, later): a valid
// email header or a 401.
export function requireStaff(config: Config): RequestHandler {
  return (req, res, next) => {
    const email = headerValue(
      req.headers[config.authEmailHeader],
    )?.toLowerCase();
    if (email === undefined || !Email.safeParse(email).success) {
      next(new HttpError("unauthenticated"));
      return;
    }
    res.locals.staff = {
      email,
      name:
        config.authNameHeader === null
          ? null
          : headerValue(req.headers[config.authNameHeader]),
      isAdmin: config.adminEmails.has(email),
      hasSiteRole:
        config.wardenEmails.has(email) || config.superUserEmails.has(email),
    };
    next();
  };
}

// The signed-in staff member, in a route behind requireStaff. Missing means
// the route was mounted outside it: a bug, so a 500 rather than a guess.
export function staffOf(res: Response): StaffMember {
  const staff = res.locals.staff;
  if (staff === undefined) {
    throw new Error("staffOf() used on a route outside requireStaff");
  }
  return staff;
}

// For admin routes, after requireStaff: anyone not in ADMIN_EMAILS gets a
// 403. Admin routes arrive with the HRT sync (work package E).
export function requireAdmin(): RequestHandler {
  return (_req, res, next) => {
    if (!staffOf(res).isAdmin) {
      next(new HttpError("forbidden", "Only admins can do that."));
      return;
    }
    next();
  };
}
