import { Router } from "express";
import type { Branding } from "../branding.js";
import type { SyncRunner } from "../hrt/runner.js";
import { hrtSyncRoutes } from "./hrt-sync.js";
import { meRoutes } from "./me.js";
import { organisationRoutes } from "./organisation.js";

export interface RouteDependencies {
  branding: Branding;
  hrtSync: Pick<SyncRunner, "runNow" | "status">;
}

// Every dashboard route under /api. Each work package adds its routes here.
export function apiRoutes({ branding, hrtSync }: RouteDependencies): Router {
  const router = Router();
  router.use(meRoutes());
  router.use(organisationRoutes(branding));
  router.use(hrtSyncRoutes(hrtSync));
  return router;
}
