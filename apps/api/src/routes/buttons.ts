import {
  Button,
  ButtonList,
  CopyButtonRequest,
  ReorderButtonsRequest,
  SaveButtonRequest,
} from "@nextreception/contract";
import { Router } from "express";
import {
  copyButton,
  createButton,
  deleteButton,
  getButton,
  listButtons,
  reorderButtons,
  saveButton,
  setButtonActive,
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

  router.put("/sites/:id/buttons/order", admin, async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    const { buttonIds } = parseBody(ReorderButtonsRequest, req.body);
    const list = await reorderButtons(
      db,
      siteId,
      buttonIds,
      staffOf(res).email,
    );
    sendValid(res, ButtonList, list);
  });

  for (const [action, isActive] of [
    ["deactivate", false],
    ["reactivate", true],
  ] as const) {
    router.post(`/buttons/:id/${action}`, admin, async (req, res) => {
      const id = pathId(req, NO_BUTTON);
      const button = await setButtonActive(
        db,
        id,
        isActive,
        staffOf(res).email,
      );
      sendValid(res, Button, button);
    });
  }

  router.post("/buttons/:id/copy", admin, async (req, res) => {
    const id = pathId(req, NO_BUTTON);
    const { siteId } = parseBody(CopyButtonRequest, req.body);
    const copy = await copyButton(db, id, siteId, staffOf(res).email);
    sendValid(res, Button, copy, 201);
  });

  router.delete("/buttons/:id", admin, async (req, res) => {
    await deleteButton(db, pathId(req, NO_BUTTON), staffOf(res).email);
    res.status(204).end();
  });

  return router;
}
