import { PersonEmail, SetEmailOverrideRequest } from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import {
  clearEmailOverride,
  personEmail,
  setEmailOverride,
} from "../email-overrides.js";
import { HttpError } from "../errors.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { pathId } from "./path-id.js";

// Email overrides (brief 4, G3), for admins only. The CSRF check in front
// of /api covers the changes.

const NO_PERSON = "There's no active person with that id.";

export function personEmailRoutes(db: Database): Router {
  const router = Router();
  router.use("/people/:id/email", requireAdmin());

  router.get("/people/:id/email", async (req, res) => {
    const email = await personEmail(db, pathId(req, NO_PERSON));
    if (email === null) throw new HttpError("not_found", NO_PERSON);
    sendValid(res, PersonEmail, email);
  });

  router.put("/people/:id/email", async (req, res) => {
    const personId = pathId(req, NO_PERSON);
    const { emailOverride } = parseBody(SetEmailOverrideRequest, req.body);
    const result = await setEmailOverride(db, {
      personId,
      address: emailOverride,
      by: staffOf(res).email,
    });
    if (!result.ok) {
      if (!result.inUse) throw new HttpError("not_found", NO_PERSON);
      throw new HttpError(
        "conflict",
        "Another active person already has that address.",
        [{ path: "emailOverride", rule: "email_in_use" }],
      );
    }
    sendValid(res, PersonEmail, result.email);
  });

  router.delete("/people/:id/email", async (req, res) => {
    const email = await clearEmailOverride(db, {
      personId: pathId(req, NO_PERSON),
      by: staffOf(res).email,
    });
    if (email === null) throw new HttpError("not_found", NO_PERSON);
    sendValid(res, PersonEmail, email);
  });

  return router;
}
