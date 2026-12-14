import {
  VisitClaim,
  VisitDetail,
  VisitList,
  VisitSignOut,
  VisitWindowRequest,
  VisitsQuery,
} from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { visitAccess } from "../visit-access.js";
import {
  claimVisitFromDashboard,
  getVisit,
  listVisits,
  setVisitWindowFromDashboard,
  signOutVisit,
  visitPhoto,
} from "../visits.js";
import { type VisitEvents, noVisitEvents } from "../visit-events.js";
import { NO_VISIT, pathId } from "./path-id.js";

// Visits (brief 3, F3), for any staff member, each limited to what they
// may see (D69). The query string is read through its schema as a body
// would be. Every response, the photo included, is no-store.
export function visitRoutes(
  db: Database,
  filesDir: string,
  onNotificationsQueued: () => void = () => undefined,
  now: () => Date = () => new Date(),
  // Told of each change to a visit once it's committed (B1).
  visitEvents: VisitEvents = noVisitEvents(),
): Router {
  const router = Router();

  router.get("/visits", async (req, res) => {
    const query = parseBody(VisitsQuery, req.query);
    const access = await visitAccess(db, staffOf(res));
    sendValid(res, VisitList, await listVisits(db, access, query));
  });

  router.get("/visits/:id", async (req, res) => {
    const id = pathId(req, NO_VISIT);
    const access = await visitAccess(db, staffOf(res));
    sendValid(res, VisitDetail, await getVisit(db, access, id, now()));
  });

  router.get("/visits/:id/photo", async (req, res) => {
    const id = pathId(req, NO_VISIT);
    const access = await visitAccess(db, staffOf(res));
    const jpeg = await visitPhoto(db, filesDir, access, id);
    if (jpeg === null) {
      throw new HttpError("not_found", "This visit has no photo.");
    }
    res.type("image/jpeg").send(jpeg);
  });

  // Signing a visitor out (F4). The CSRF check in front of /api covers it.
  router.post("/visits/:id/sign-out", async (req, res) => {
    const id = pathId(req, NO_VISIT);
    const staff = staffOf(res);
    const access = await visitAccess(db, staff);
    const signOut = await signOutVisit(db, access, id, staff.email);
    if (!signOut.alreadySignedOut) {
      visitEvents.publish({
        visitId: id,
        siteId: signOut.visit.siteId,
        change: "SIGNED_OUT",
      });
    }
    sendValid(res, VisitSignOut, signOut);
  });

  // Claiming a visit (brief 4, D3). The CSRF check in front of /api covers
  // it.
  router.post("/visits/:id/claim", async (req, res) => {
    const id = pathId(req, NO_VISIT);
    const staff = staffOf(res);
    const access = await visitAccess(db, staff);
    const claim = await claimVisitFromDashboard(
      db,
      access,
      id,
      staff.email,
      now(),
    );
    if (!claim.alreadyClaimed) {
      onNotificationsQueued();
      visitEvents.publish({
        visitId: id,
        siteId: claim.visit.siteId,
        change: "CLAIMED",
      });
    }
    sendValid(res, VisitClaim, claim);
  });

  // When the visitor will leave (brief 4, F1). The CSRF check in front of
  // /api covers it.
  router.patch("/visits/:id/window", async (req, res) => {
    const id = pathId(req, NO_VISIT);
    const { until } = parseBody(VisitWindowRequest, req.body);
    const staff = staffOf(res);
    const access = await visitAccess(db, staff);
    const visit = await setVisitWindowFromDashboard(
      db,
      access,
      id,
      until,
      staff.email,
      now(),
    );
    visitEvents.publish({
      visitId: id,
      siteId: visit.siteId,
      change: "WINDOW_SET",
    });
    sendValid(res, VisitDetail, visit);
  });

  return router;
}
