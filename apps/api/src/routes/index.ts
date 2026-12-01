import { Router } from "express";
import { meRoutes } from "./me.js";

// Every dashboard route under /api. Each work package adds its routes here.
export function apiRoutes(): Router {
  const router = Router();
  router.use(meRoutes());
  return router;
}
