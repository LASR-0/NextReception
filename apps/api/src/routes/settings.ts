import { Settings, UpdateSettingsRequest } from "@nextreception/contract";
import { Router } from "express";
import { readSettings, updateSettings } from "../admin-settings.js";
import type { Database } from "../db.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";

// The settings admins can change (brief 3, F1), for admins only. The CSRF
// check in front of /api covers the change.
export function settingsRoutes(db: Database): Router {
  const router = Router();
  router.use("/settings", requireAdmin());

  router.get("/settings", async (_req, res) => {
    sendValid(res, Settings, await readSettings(db));
  });

  router.patch("/settings", async (req, res) => {
    const update = parseBody(UpdateSettingsRequest, req.body);
    const settings = await updateSettings(db, update, staffOf(res).email);
    sendValid(res, Settings, settings);
  });

  return router;
}
