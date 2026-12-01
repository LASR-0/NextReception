import { Router } from "express";
import type { Branding } from "../branding.js";
import { meRoutes } from "./me.js";
import { organisationRoutes } from "./organisation.js";

export interface RouteDependencies {
  branding: Branding;
}

// Every dashboard route under /api. Each work package adds its routes here.
export function apiRoutes({ branding }: RouteDependencies): Router {
  const router = Router();
  router.use(meRoutes());
  router.use(organisationRoutes(branding));
  return router;
}
