import {
  CreateSiteRequest,
  Site,
  SiteList,
  UpdateSiteRequest,
} from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { NO_SITE, pathId } from "./path-id.js";
import { discardChanges, publishSite } from "../publish.js";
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
    sendValid(res, Site, await getSite(db, pathId(req, NO_SITE)));
  });

  router.patch("/sites/:id", async (req, res) => {
    const id = pathId(req, NO_SITE);
    const update = parseBody(UpdateSiteRequest, req.body);
    sendValid(res, Site, await updateSite(db, id, update, staffOf(res).email));
  });

  // Publish and discard (D59), each answering with the site as it is then.
  router.post("/sites/:id/publish", async (req, res) => {
    const id = pathId(req, NO_SITE);
    await publishSite(db, id, staffOf(res).email);
    sendValid(res, Site, await getSite(db, id));
  });

  router.post("/sites/:id/discard", async (req, res) => {
    const id = pathId(req, NO_SITE);
    await discardChanges(db, id, staffOf(res).email);
    sendValid(res, Site, await getSite(db, id));
  });

  router.delete("/sites/:id", async (req, res) => {
    await deleteSite(db, pathId(req, NO_SITE), staffOf(res).email);
    res.status(204).end();
  });

  return router;
}
