import {
  VisitDetail,
  VisitList,
  VisitSignOut,
  VisitsQuery,
} from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { visitAccess } from "../visit-access.js";
import { getVisit, listVisits, signOutVisit, visitPhoto } from "../visits.js";
import { NO_VISIT, pathId } from "./path-id.js";

// Visits (brief 3, F3), for any staff member, each limited to what they
// may see (D69). The query string is read through its schema as a body
// would be. Every response, the photo included, is no-store.
export function visitRoutes(db: Database, filesDir: string): Router {
  const router = Router();

  router.get("/visits", async (req, res) => {
    const query = parseBody(VisitsQuery, req.query);
    const access = await visitAccess(db, staffOf(res));
    sendValid(res, VisitList, await listVisits(db, access, query));
  });

  router.get("/visits/:id", async (req, res) => {
    const id = pathId(req, NO_VISIT);
    const access = await visitAccess(db, staffOf(res));
    sendValid(res, VisitDetail, await getVisit(db, access, id));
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
    sendValid(
      res,
      VisitSignOut,
      await signOutVisit(db, access, id, staff.email),
    );
  });

  return router;
}
