import { SiteDepartmentList } from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { listSiteDepartments } from "../departments.js";
import { requireAdmin } from "../identity.js";
import { sendValid } from "../respond.js";
import { NO_SITE, pathId } from "./path-id.js";

// A site's departments and their contacts (brief 2, E), for admins only
// (D45). The CSRF check in front of /api covers the changes.
export function departmentRoutes(db: Database): Router {
  const router = Router();
  const admin = requireAdmin();

  router.get("/sites/:id/departments", admin, async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    sendValid(res, SiteDepartmentList, await listSiteDepartments(db, siteId));
  });

  return router;
}
