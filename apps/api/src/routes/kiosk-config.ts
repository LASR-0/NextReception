import {
  KIOSK_CONFIG_VERSION,
  KioskConfig,
  KioskConfigQuery,
  KioskHostSearch,
  KioskHostSearchRequest,
  NO_KIOSK_THEME,
  imagePath,
} from "@nextreception/contract";
import { Router } from "express";
import type { Branding } from "../branding.js";
import { currentKioskConfig } from "../current-kiosk-config.js";
import { type KioskOrganisation, NOT_SHOWN } from "../kiosk-config.js";
import type { Theme } from "../theme.js";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { searchHostsIn } from "../host-search.js";
import { requireAdmin } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { publishedKioskConfig } from "../publish.js";
import { sendValid } from "../respond.js";
import { getSite } from "../sites.js";
import { logoUrl } from "./organisation.js";
import { NO_SITE, pathId } from "./path-id.js";

// An admin's preview of a site's kiosk configuration (brief 2, F1, F5), for
// the version asked for (D57): from its setup as it is now, or as last
// published, which is what the kiosk shows (D59). The kiosk's own route,
// from the published setup, comes with devices in brief 3. And the
// kiosk's host search in the setup as it is now, for Kiosk setup's Try it.
export function kioskConfigRoutes(
  db: Database,
  branding: Branding,
  theme: Theme | null,
): Router {
  const router = Router();
  // The organisation as the preview shows it: its logo by the dashboard's
  // route, and its colours (D120).
  const organisation: KioskOrganisation = {
    logoUrl: logoUrl(branding.logo),
    theme: theme?.colours ?? NO_KIOSK_THEME,
  };

  router.get("/sites/:id/kiosk-config", requireAdmin(), async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    const { version = KIOSK_CONFIG_VERSION, source = "current" } = parseBody(
      KioskConfigQuery,
      req.query,
    );
    if (source === "published") {
      // An unknown site is a 404, before whether it's published.
      await getSite(db, siteId);
      const config = await publishedKioskConfig(
        db,
        siteId,
        organisation,
        version,
        imagePath,
      );
      if (config === null) {
        throw new HttpError(
          "not_found",
          "This site hasn't been published yet.",
        );
      }
      sendValid(res, KioskConfig, config);
      return;
    }

    sendValid(
      res,
      KioskConfig,
      await currentKioskConfig(db, siteId, organisation, version),
    );
  });

  // "Who are you here to see?" as the kiosk answers it (D78): active people
  // at any site, then the departments a visitor can pick, by the button's
  // host scope; but from the setup as it is now, so Try it finds what the
  // iPad will once it's published. The search is in the body, never
  // logged, as the kiosk's is.
  router.post("/sites/:id/hosts/search", requireAdmin(), async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    const request = parseBody(KioskHostSearchRequest, req.body);
    const config = await currentKioskConfig(
      db,
      siteId,
      NOT_SHOWN,
      KIOSK_CONFIG_VERSION,
    );
    sendValid(
      res,
      KioskHostSearch,
      await searchHostsIn(db, siteId, config, request),
    );
  });

  return router;
}
