import { AwayStatus, SetAwayRequest } from "@nextreception/contract";
import { type Response, Router } from "express";
import { awayStatus, endAway, setAway, todayFor } from "../away.js";
import { personForEmail } from "../claims.js";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { pathId } from "./path-id.js";

// Away periods (brief 4, G1; D91): your own at /api/me/away, anyone's at
// /api/people/{id}/away for admins. The CSRF check in front of /api covers
// the changes.

const NO_PERSON = "There's no active person with that id.";
const NOT_IN_HRT =
  "Only people in HRT can be away, and your email doesn't match anyone active there.";

export function awayRoutes(
  db: Database,
  now: () => Date = () => new Date(),
): Router {
  const router = Router();

  const yourself = async (res: Response) => {
    const personId = await personForEmail(db, staffOf(res).email);
    if (personId === null) throw new HttpError("forbidden", NOT_IN_HRT);
    return personId;
  };
  const anyone = (req: Parameters<typeof pathId>[0]) => pathId(req, NO_PERSON);

  const show = async (res: Response, personId: number) => {
    const today = await todayFor(db, personId, now());
    if (today === null) throw new HttpError("not_found", NO_PERSON);
    sendValid(res, AwayStatus, await awayStatus(db, personId, today));
  };
  const set = async (res: Response, personId: number, body: unknown) => {
    const { firstDay, lastDay } = parseBody(SetAwayRequest, body);
    const result = await setAway(db, {
      personId,
      firstDay,
      lastDay,
      setVia: "DASHBOARD",
      setBy: staffOf(res).email,
      now: now(),
    });
    if (!result.ok) {
      if (result.problem === null) throw new HttpError("not_found", NO_PERSON);
      const { path, rule, message } = result.problem;
      throw new HttpError("bad_request", message, [{ path, rule }]);
    }
    sendValid(res, AwayStatus, result.status);
  };
  const end = async (res: Response, personId: number) => {
    const status: AwayStatus | null = await endAway(db, {
      personId,
      by: staffOf(res).email,
      now: now(),
    });
    if (status === null) throw new HttpError("not_found", NO_PERSON);
    sendValid(res, AwayStatus, status);
  };

  router.get("/me/away", async (_req, res) => {
    await show(res, await yourself(res));
  });
  router.put("/me/away", async (req, res) => {
    await set(res, await yourself(res), req.body);
  });
  router.delete("/me/away", async (_req, res) => {
    await end(res, await yourself(res));
  });

  router.use("/people/:id/away", requireAdmin());
  router.get("/people/:id/away", async (req, res) => {
    await show(res, anyone(req));
  });
  router.put("/people/:id/away", async (req, res) => {
    await set(res, anyone(req), req.body);
  });
  router.delete("/people/:id/away", async (req, res) => {
    await end(res, anyone(req));
  });

  return router;
}
