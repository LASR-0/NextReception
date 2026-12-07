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
import { HttpError } from "../errors.js";
import { requireAdmin } from "../identity.js";
import { buildKioskConfig } from "../kiosk-config.js";
import { parseBody } from "../parse-body.js";
import { publishedKioskSetup, publishedSetup } from "../publish.js";
import { sendValid } from "../respond.js";
import { getSite } from "../sites.js";
import { logoUrl } from "./organisation.js";
import { NO_SITE, pathId } from "./path-id.js";

// An admin's preview of a site's kiosk configuration (brief 2, F1, F5), for
// the version asked for (D57): from its setup as it is now, or as last
// published, which is what the kiosk shows (D59). The kiosk's own route,
// from the published setup, comes with devices in brief 3.
export function kioskConfigRoutes(db: Database, branding: Branding): Router {
  const router = Router();

  router.get("/sites/:id/kiosk-config", requireAdmin(), async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    const { version = KIOSK_CONFIG_VERSION, source = "current" } = parseBody(
      KioskConfigQuery,
      req.query,
    );
    const site = await getSite(db, siteId);
    const logo = logoUrl(branding.logo);

    if (source === "published") {
      const published = await publishedSetup(db, siteId);
      if (published === null) {
        throw new HttpError(
          "not_found",
          "This site hasn't been published yet.",
        );
      }
      const departments = await db.department.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
      });
      const setup = publishedKioskSetup(published.setup, departments, logo);
      sendValid(res, KioskConfig, buildKioskConfig(setup, version));
      return;
    }

    const { buttons } = await listButtons(db, siteId);
    const { departments } = await listSiteDepartments(db, siteId);
    const config = buildKioskConfig(
      { site, logoUrl: logo, buttons, departments },
      version,
    );
    sendValid(res, KioskConfig, config);
  });

  return router;
}
