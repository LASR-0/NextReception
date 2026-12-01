import { HrtSyncStatus } from "@nextreception/contract";
import { Router } from "express";
import { HttpError } from "../errors.js";
import type { SyncRunner } from "../hrt/runner.js";
import { requireAdmin, staffOf } from "../identity.js";
import { sendValid } from "../respond.js";

// The HRT sync's status (any staff member), and "Sync now" (admins only).
// "Sync now" answers at once with 202; the sync runs in the background and
// the dashboard follows it with GET. A second press while one runs gets 409.
// The CSRF check in front of /api covers the POST.
export function hrtSyncRoutes(
  runner: Pick<SyncRunner, "runNow" | "status">,
): Router {
  const router = Router();

  router.get("/hrt-sync", async (_req, res) => {
    sendValid(res, HrtSyncStatus, await runner.status());
  });

  router.post("/hrt-sync", requireAdmin(), async (_req, res, next) => {
    if (!runner.runNow(staffOf(res).email)) {
      next(new HttpError("conflict", "A sync is already running."));
      return;
    }
    sendValid(res, HrtSyncStatus, await runner.status(), 202);
  });

  return router;
}
