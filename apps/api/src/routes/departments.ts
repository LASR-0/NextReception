import { SiteDepartment, SiteDepartmentList } from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import { listSiteDepartments, setDepartmentHidden } from "../departments.js";
import { requireAdmin, staffOf } from "../identity.js";
import { sendValid } from "../respond.js";
import { NO_DEPARTMENT, NO_SITE, pathId } from "./path-id.js";

// A site's departments, with their HRT managers (brief 2, E; D84), for
// admins only (D45). The CSRF check in front of /api covers the changes.
export function departmentRoutes(db: Database): Router {
  const router = Router();
  const admin = requireAdmin();

  router.get("/sites/:id/departments", admin, async (req, res) => {
    const siteId = pathId(req, NO_SITE);
    sendValid(res, SiteDepartmentList, await listSiteDepartments(db, siteId));
  });

  for (const [action, hidden] of [
    ["hide", true],
    ["show", false],
  ] as const) {
    router.post(
      `/sites/:id/departments/:departmentId/${action}`,
      admin,
      async (req, res) => {
        const siteId = pathId(req, NO_SITE);
        const departmentId = pathId(req, NO_DEPARTMENT, "departmentId");
        const department = await setDepartmentHidden(
          db,
          siteId,
          departmentId,
          hidden,
          staffOf(res).email,
        );
        sendValid(res, SiteDepartment, department);
      },
    );
  }

  return router;
}
