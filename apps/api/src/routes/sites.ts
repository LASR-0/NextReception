import { CreateSiteRequest, Site, SiteList } from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { createSite, listSites } from "../sites.js";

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

  return router;
}
