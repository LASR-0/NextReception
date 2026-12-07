import { Button, ButtonList, SaveButtonRequest } from "@nextreception/contract";
import { Router } from "express";
import {
  createButton,
  getButton,
  listButtons,
  saveButton,
} from "../buttons.js";
import type { Database } from "../db.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { NO_BUTTON, NO_SITE, pathId } from "./path-id.js";

// A site's buttons (brief 2, D2), for admins only, each saved whole. The
// CSRF check in front of /api covers the changes.
export function buttonRoutes(db: Database): Router {
  const router = Router();
  const admin = requireAdmin();

  router.get("/sites/:id/buttons", admin, async (req, res) => {
    sendValid(res, ButtonList, await listButtons(db, pathId(req, NO_SITE)));
  });

  router.post("/sites/:id/buttons", admin, async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    const input = parseBody(SaveButtonRequest, req.body);
    const button = await createButton(db, siteId, input, staffOf(res).email);
    sendValid(res, Button, button, 201);
  });

  router.get("/buttons/:id", admin, async (req, res) => {
    sendValid(res, Button, await getButton(db, pathId(req, NO_BUTTON)));
  });

  router.put("/buttons/:id", admin, async (req, res) => {
    const id = pathId(req, NO_BUTTON);
    const input = parseBody(SaveButtonRequest, req.body);
    sendValid(res, Button, await saveButton(db, id, input, staffOf(res).email));
  });

  return router;
}
