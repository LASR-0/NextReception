import {
  CreateSiteRequest,
  Site,
  SiteList,
  UpdateSiteRequest,
} from "@nextreception/contract";
import { type Request, Router } from "express";
import { HttpError } from "../errors.js";
import type { Database } from "../db.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import {
  createSite,
  deleteSite,
  getSite,
  listSites,
  updateSite,
} from "../sites.js";

// Kiosk sites (brief 2, C), for admins only (D45). The CSRF check in front
// of /api covers the changes.
export function siteRoutes(db: Database): Router {
  const router = Router();
  router.use("/sites", requireAdmin());

  router.get("/sites", async (_req, res) => {
    sendValid(res, SiteList, await listSites(db));
  });

  router.post("/sites", async (req, res) => {
    const { locationId } = parseBody(CreateSiteRequest, req.body);
    const site = await createSite(db, locationId, staffOf(res).email);
    sendValid(res, Site, site, 201);
  });

  router.get("/sites/:id", async (req, res) => {
    sendValid(res, Site, await getSite(db, siteIdOf(req)));
  });

  router.patch("/sites/:id", async (req, res) => {
    const id = siteIdOf(req);
    const update = parseBody(UpdateSiteRequest, req.body);
    sendValid(res, Site, await updateSite(db, id, update, staffOf(res).email));
  });

  router.delete("/sites/:id", async (req, res) => {
    await deleteSite(db, siteIdOf(req), staffOf(res).email);
    res.status(204).end();
  });

  return router;
}

// The largest id the database holds (Prisma's Int is 32-bit).
const MAX_ID = 2_147_483_647;

// A site id in the path: a positive whole number the database could hold,
// or there's no such site.
function siteIdOf(req: Request): number {
  const id = req.params.id;
  const number =
    typeof id === "string" && /^[1-9]\d*$/.test(id) ? Number(id) : 0;
  if (number < 1 || number > MAX_ID) {
    throw new HttpError("not_found", "There's no site with that id.");
  }
  return number;
}
