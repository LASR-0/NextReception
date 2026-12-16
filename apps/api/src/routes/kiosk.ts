import {
  KIOSK_CONFIG_VERSION,
  KIOSK_CONFIG_VERSION_HEADER,
  kioskImagePath,
  KioskCheckIn,
  KioskCheckInRequest,
  KioskConfig,
  KioskConfigVersion,
  KioskHostSearch,
  KioskHostSearchRequest,
  KioskPairing,
  KioskPairRequest,
  KioskReturningVisitor,
  KioskSignIn,
  KioskSignInRequest,
  KioskSignOut,
  KioskSignOutRequest,
  KioskSignedInList,
  KioskVisitorLookup,
  KioskVisitorRequest,
  SIGN_IN_BODY_LIMIT_BYTES,
} from "@nextreception/contract";
import express, { type Request, Router } from "express";
import type { Branding } from "../branding.js";
import type { Database } from "../db.js";
import { checkIn, pairDevice } from "../devices.js";
import { searchHosts } from "../host-search.js";
import {
  NOT_PUBLISHED,
  configFingerprint,
  publishedKioskConfig,
} from "../publish.js";
import { readImage } from "../images.js";
import { NOT_SHOWN, type KioskOrganisation } from "../kiosk-config.js";
import { NO_KIOSK_THEME } from "@nextreception/contract";
import type { Theme } from "../theme.js";
import { NO_IMAGE, sendImage } from "./images.js";
import { pathId } from "./path-id.js";
import { HttpError } from "../errors.js";
import { NOT_PAIRED, deviceOf, requireDevice } from "../kiosk-auth.js";
import { signOutAtKiosk, signedInVisitors } from "../kiosk-sign-out.js";
import { type VisitEvents, noVisitEvents } from "../visit-events.js";
import type { PairingGuard } from "../pairing-guard.js";
import { parseBody } from "../parse-body.js";
import { KIOSK_LIMITS, type RateLimiter, rateLimit } from "../rate-limit.js";
import { sendValid } from "../respond.js";
import { confirmVisitor, lookUpVisitor } from "../returning-visitors.js";
import { type SignInOutcome, signInVisitor } from "../sign-in.js";
import { kioskLogoUrl, sendLogo } from "./organisation.js";

// Whether the request's If-None-Match names this ETag (or any, as "*").
// A bare fingerprint counts too: the kiosk's generated client
// percent-encodes header values, quotes included, so it sends the
// fingerprint unquoted (base64url needs no encoding).
function alreadyHas(req: Request, etag: string): boolean {
  const header = req.get("If-None-Match");
  if (header === undefined) return false;
  const bare = etag.replace(/^"(.*)"$/, "$1");
  return header
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === etag || tag === bare || tag === "*");
}

// The configuration version the kiosk reads (D57), from its header.
function configVersionOf(req: Request): number {
  const version = KioskConfigVersion.safeParse(
    req.get(KIOSK_CONFIG_VERSION_HEADER),
  );
  if (!version.success) {
    throw new HttpError(
      "bad_request",
      `Send the configuration version this app reads, from 1 to ${String(KIOSK_CONFIG_VERSION)}, in the ${KIOSK_CONFIG_VERSION_HEADER} header.`,
      [{ path: KIOSK_CONFIG_VERSION_HEADER, rule: "config_version" }],
    );
  }
  return version.data;
}

export interface KioskDependencies {
  branding: Branding;
  // The organisation's colours (ORGANISATION_THEME_FILE); none by default.
  theme?: Theme | null;
  db: Database;
  // Where visitors' photos are kept (FILES_DIR).
  filesDir: string;
  limiter: RateLimiter;
  pairingGuard: PairingGuard;
  // Told of each sign-in once it's committed, to send its emails now
  // rather than at the outbox's next tick (brief 4, C2).
  onSignedIn?: (outcome: SignInOutcome) => void;
  // Told of each sign-in and sign-out once it's committed (B1).
  visitEvents?: VisitEvents;
}

// The kiosk API under /api/kiosk (brief 3), for paired iPads. Pairing is
// open to anyone holding a code, within D71's limit; everything after it
// needs a device token, and counts against the device's rate limit (D72).
// Not the dashboard's: no identity headers and no CSRF check, as no browser
// sends a bearer token by itself. Each work package adds its routes here.
export function kioskRoutes({
  branding,
  theme = null,
  db,
  filesDir,
  limiter,
  pairingGuard,
  onSignedIn = () => undefined,
  visitEvents = noVisitEvents(),
}: KioskDependencies): Router {
  const router = Router();
  // What every site's kiosk shows of the organisation (D44, D120).
  const organisation: KioskOrganisation = {
    logoUrl: kioskLogoUrl(branding.logo),
    theme: theme?.colours ?? NO_KIOSK_THEME,
  };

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
    const version = configVersionOf(req);
    const report = parseBody(KioskCheckInRequest, req.body);
    const answer = await checkIn(db, deviceOf(res), report, {
      organisation,
      version,
    });
    if (answer === null) throw new HttpError("unauthenticated", NOT_PAIRED);
    sendValid(res, KioskCheckIn, answer);
  });

  // What the kiosk shows (D1): its site's published setup, for the version
  // it reads (D57). The ETag is the check-in's fingerprint (D81), so the
  // kiosk can ask with If-None-Match and get a 304 when nothing changed.
  // Checked here rather than left to Express, which answers in full
  // whenever the request also says Cache-Control: no-cache, as clients
  // following the fetch standard add to any request with If-None-Match.
  router.get("/config", async (req, res) => {
    const version = configVersionOf(req);
    const config = await publishedKioskConfig(
      db,
      deviceOf(res).siteId,
      organisation,
      version,
    );
    if (config === null) {
      throw new HttpError("not_found", NOT_PUBLISHED);
    }
    const etag = `"${configFingerprint(config)}"`;
    res.setHeader("ETag", etag);
    if (alreadyHas(req, etag)) {
      res.status(304).end();
      return;
    }
    sendValid(res, KioskConfig, config);
  });

  // A visitor signing in, or a delivery (E2): checked against the published
  // setup and saved in one transaction, or refused with nothing saved.
  router.post(
    "/sign-in",
    rateLimit(limiter, [KIOSK_LIMITS.signIn], (_req, res) =>
      String(deviceOf(res).id),
    ),
    // Its body may hold a photo (D63), so it's read here, once the token
    // and limits have let the request through, with a larger limit than
    // the API's own; app.ts leaves this route's body to it.
    express.json({ limit: SIGN_IN_BODY_LIMIT_BYTES, inflate: false }),
    async (req, res) => {
      const version = configVersionOf(req);
      const request = parseBody(KioskSignInRequest, req.body);
      const outcome = await signInVisitor(
        db,
        filesDir,
        deviceOf(res),
        request,
        version,
      );
      onSignedIn(outcome);
      if (!outcome.repeated) {
        visitEvents.publish({
          visitId: outcome.answer.visitId,
          siteId: deviceOf(res).siteId,
          change: "SIGNED_IN",
        });
      }
      sendValid(res, KioskSignIn, outcome.answer, 201);
    },
  );

  // The sign-out screen (E5): who is signed in here, and signing one out.
  router.get("/signed-in", async (_req, res) => {
    const list = await signedInVisitors(db, deviceOf(res).siteId);
    sendValid(res, KioskSignedInList, list);
  });
  router.post("/sign-out", async (req, res) => {
    const { visitId } = parseBody(KioskSignOutRequest, req.body);
    const answer = await signOutAtKiosk(db, deviceOf(res), visitId);
    if (!answer.alreadySignedOut) {
      visitEvents.publish({
        visitId,
        siteId: deviceOf(res).siteId,
        change: "SIGNED_OUT",
      });
    }
    sendValid(res, KioskSignOut, answer);
  });

  // Returning visitors (E4, D65): "Is this you?", then their details once
  // they say yes. Both count against the lookup limit (D72), as each tries
  // an email.
  const lookupLimit = rateLimit(limiter, [KIOSK_LIMITS.lookup], (_req, res) =>
    String(deviceOf(res).id),
  );
  router.post("/visitors/lookup", lookupLimit, async (req, res) => {
    const version = configVersionOf(req);
    const request = parseBody(KioskVisitorRequest, req.body);
    const answer = await lookUpVisitor(
      db,
      deviceOf(res).siteId,
      request,
      version,
    );
    sendValid(res, KioskVisitorLookup, answer);
  });
  router.post("/visitors/confirm", lookupLimit, async (req, res) => {
    const version = configVersionOf(req);
    const request = parseBody(KioskVisitorRequest, req.body);
    const answer = await confirmVisitor(
      db,
      filesDir,
      deviceOf(res).siteId,
      request,
      version,
    );
    sendValid(res, KioskReturningVisitor, answer);
  });

  // "Who are you here to see?" (D2, D78), as the visitor types, so with a
  // limit of its own (D72). The search is in the body, never logged.
  router.post(
    "/hosts/search",
    rateLimit(limiter, [KIOSK_LIMITS.search], (_req, res) =>
      String(deviceOf(res).id),
    ),
    async (req, res) => {
      const version = configVersionOf(req);
      const request = parseBody(KioskHostSearchRequest, req.body);
      const answer = await searchHosts(
        db,
        deviceOf(res).siteId,
        request,
        version,
      );
      sendValid(res, KioskHostSearch, answer);
    },
  );

  // An image the site's published configuration names (a courier's logo,
  // a delivery's directions photo), and no other: an iPad sees only what
  // its kiosk shows.
  router.get("/images/:id", async (req, res) => {
    const id = pathId(req, NO_IMAGE);
    const config = await publishedKioskConfig(
      db,
      deviceOf(res).siteId,
      NOT_SHOWN,
      KIOSK_CONFIG_VERSION,
    );
    const url = kioskImagePath(id);
    const named = (config?.buttons ?? []).some(
      (button) =>
        button.type === "DELIVERY" &&
        (button.directionsPhotoUrl === url ||
          button.couriers.some((courier) => courier.logoUrl === url)),
    );
    const image = named ? await readImage(db, id) : null;
    if (image === null) throw new HttpError("not_found", NO_IMAGE);
    sendImage(res, image);
  });

  // The organisation's logo, as the configuration's logoUrl names it.
  router.get("/logo", (_req, res, next) => {
    sendLogo(branding.logo, res, next);
  });

  return router;
}
