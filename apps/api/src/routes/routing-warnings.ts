import { RoutingWarnings } from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { requireAdmin } from "../identity.js";
import { sendValid } from "../respond.js";
import { routingWarnings } from "../routing-warnings.js";

// Where emails would reach nobody now (brief 4, C3), for admins only.
export function routingWarningRoutes(db: Database): Router {
  const router = Router();
  router.use("/routing-warnings", requireAdmin());

  router.get("/routing-warnings", async (_req, res) => {
    sendValid(res, RoutingWarnings, await routingWarnings(db, new Date()));
  });

  return router;
}
