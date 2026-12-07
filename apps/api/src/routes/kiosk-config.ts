import {
  KIOSK_CONFIG_VERSION,
  KioskConfig,
  KioskConfigQuery,
} from "@nextreception/contract";
import { Router } from "express";
import type { Branding } from "../branding.js";
import { listButtons } from "../buttons.js";
import type { Database } from "../db.js";
import { listSiteDepartments } from "../departments.js";
import { requireAdmin } from "../identity.js";
import { buildKioskConfig } from "../kiosk-config.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { getSite } from "../sites.js";
import { logoUrl } from "./organisation.js";
import { NO_SITE, pathId } from "./path-id.js";

// An admin's preview of a site's kiosk configuration (brief 2, F1), built
// from its setup as it is now, for the version asked for (D57). The kiosk's
// own route, from the published setup, comes with devices in brief 3.
export function kioskConfigRoutes(db: Database, branding: Branding): Router {
  const router = Router();

  router.get("/sites/:id/kiosk-config", requireAdmin(), async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    const { version = KIOSK_CONFIG_VERSION } = parseBody(
      KioskConfigQuery,
      req.query,
    );
    const site = await getSite(db, siteId);
    const { buttons } = await listButtons(db, siteId);
    const { departments } = await listSiteDepartments(db, siteId);
    const config = buildKioskConfig(
      { site, logoUrl: logoUrl(branding.logo), buttons, departments },
      version,
    );
    sendValid(res, KioskConfig, config);
  });

  return router;
}
