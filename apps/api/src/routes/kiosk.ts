import {
  KioskCheckIn,
  KioskCheckInRequest,
  KioskPairing,
  KioskPairRequest,
} from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { checkIn, pairDevice } from "../devices.js";
import { HttpError } from "../errors.js";
import { NOT_PAIRED, deviceOf, requireDevice } from "../kiosk-auth.js";
import type { PairingGuard } from "../pairing-guard.js";
import { parseBody } from "../parse-body.js";
import { KIOSK_LIMITS, type RateLimiter, rateLimit } from "../rate-limit.js";
import { sendValid } from "../respond.js";

export interface KioskDependencies {
  db: Database;
  limiter: RateLimiter;
  pairingGuard: PairingGuard;
}

// The kiosk API under /api/kiosk (brief 3), for paired iPads. Pairing is
// open to anyone holding a code, within D71's limit; everything after it
// needs a device token, and counts against the device's rate limit (D72).
// Not the dashboard's: no identity headers and no CSRF check, as no browser
// sends a bearer token by itself. Each work package adds its routes here.
export function kioskRoutes({
  db,
  limiter,
  pairingGuard,
}: KioskDependencies): Router {
  const router = Router();

  router.post("/pair", async (req, res) => {
    const closedForMs = pairingGuard.closedForMs();
    if (closedForMs > 0) {
      res.setHeader("Retry-After", String(Math.ceil(closedForMs / 1000)));
      throw new HttpError(
        "too_many_requests",
        "Pairing is paused after too many wrong codes. Try again in a few minutes.",
      );
    }
    // A malformed code is no guess, so it's refused before it counts.
    const { code } = parseBody(KioskPairRequest, req.body);
    const attempt = pairingGuard.attempt();
    const paired = await pairDevice(db, code);
    if (paired === null) {
      attempt.wrong();
      throw new HttpError(
        "bad_request",
        "That code didn't work. Codes work once, for 10 minutes: ask an admin for a new one if it's expired.",
        [{ path: "code", rule: "pairing_code_not_valid" }],
      );
    }
    attempt.right();
    sendValid(res, KioskPairing, paired);
  });

  router.use(
    requireDevice(db),
    rateLimit(limiter, [KIOSK_LIMITS.kiosk], (_req, res) =>
      String(deviceOf(res).id),
    ),
  );

  // About once a minute, from every paired iPad (C4).
  router.post("/check-in", async (req, res) => {
    const report = parseBody(KioskCheckInRequest, req.body);
    const answer = await checkIn(db, deviceOf(res), report);
    if (answer === null) throw new HttpError("unauthenticated", NOT_PAIRED);
    sendValid(res, KioskCheckIn, answer);
  });

  return router;
}
