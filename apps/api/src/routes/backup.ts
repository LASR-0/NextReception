import { BackupStatus, SetBackupRequest } from "@nextreception/contract";
import { type Response, Router } from "express";
import { backupStatus, removeBackup, setBackup } from "../backups.js";
import { personForEmail } from "../claims.js";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { pathId } from "./path-id.js";

// Backups (brief 4, G2; D88): your own at /api/me/backup, anyone's at
// /api/people/{id}/backup for admins. The CSRF check in front of /api
// covers the changes.

const NO_PERSON = "There's no active person with that id.";
const NOT_IN_HRT =
  "Only people in HRT have a backup, and your email doesn't match anyone active there.";

export function backupRoutes(db: Database): Router {
  const router = Router();

  const yourself = async (res: Response) => {
    const personId = await personForEmail(db, staffOf(res).email);
    if (personId === null) throw new HttpError("forbidden", NOT_IN_HRT);
    return personId;
  };
  const anyone = (req: Parameters<typeof pathId>[0]) => pathId(req, NO_PERSON);

  const show = async (res: Response, personId: number) => {
    const status = await backupStatus(db, personId);
    if (status === null) throw new HttpError("not_found", NO_PERSON);
    sendValid(res, BackupStatus, status);
  };
  const set = async (res: Response, personId: number, body: unknown) => {
    const { backupPersonId } = parseBody(SetBackupRequest, body);
    const result = await setBackup(db, {
      personId,
      backupPersonId,
      by: staffOf(res).email,
    });
    if (!result.ok) {
      if (result.problem === null) throw new HttpError("not_found", NO_PERSON);
      throw new HttpError("bad_request", result.problem.message, [
        { path: "backupPersonId", rule: result.problem.rule },
      ]);
    }
    sendValid(res, BackupStatus, result.status);
  };
  const remove = async (res: Response, personId: number) => {
    const status = await removeBackup(db, {
      personId,
      by: staffOf(res).email,
    });
    if (status === null) throw new HttpError("not_found", NO_PERSON);
    sendValid(res, BackupStatus, status);
  };

  router.get("/me/backup", async (_req, res) => {
    await show(res, await yourself(res));
  });
  router.put("/me/backup", async (req, res) => {
    await set(res, await yourself(res), req.body);
  });
  router.delete("/me/backup", async (_req, res) => {
    await remove(res, await yourself(res));
  });

  router.use("/people/:id/backup", requireAdmin());
  router.get("/people/:id/backup", async (req, res) => {
    await show(res, anyone(req));
  });
  router.put("/people/:id/backup", async (req, res) => {
    await set(res, anyone(req), req.body);
  });
  router.delete("/people/:id/backup", async (req, res) => {
    await remove(res, anyone(req));
  });

  return router;
}
