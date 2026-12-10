import { z } from "zod";
import { PersonSummary } from "./person.js";

// A department as a site's Departments page shows it (brief 2, E1). Who
// answers for a department is HRT's business (D84): its managers there
// who are based at the site, all of them; a manager at another site is
// never told (D86). A department with no such manager is left off the
// site's kiosk until HRT names one, and the page says so, so the people
// who keep HRT's data keep it right.
export const SiteDepartment = z
  .object({
    id: z.number().int(),
    name: z.string(),
    parentId: z
      .number()
      .int()
      .nullable()
      .describe("The department above it in this list; null at the top"),
    depth: z
      .number()
      .int()
      .min(0)
      .describe("How far down the tree it sits in this list, from 0"),
    hidden: z
      .boolean()
      .describe("An admin has left it off this site's kiosk (D48)"),
    managers: z
      .array(PersonSummary)
      .describe(
        "Its managers in HRT, by name, inactive ones flagged, each with where they're based: those active and based at this site are told when a visitor picks it here (D86)",
      ),
    hasHrtManager: z
      .boolean()
      .describe(
        "Whether HRT names an active manager anywhere. When it doesn't, the department is off the kiosk, and the page warns: there's no department manager assigned in HRT, so this department is hidden; to fix it, update the department in HRT",
      ),
    hasManagerAtSite: z
      .boolean()
      .describe(
        "Whether one of its active HRT managers is based at this site (D86). When none is, the department is off this site's kiosk; if it has managers elsewhere, the page warns: its managers in HRT are all based at other sites, so this department is hidden here; to fix it, update the department in HRT",
      ),
    onKiosk: z
      .boolean()
      .describe(
        "Whether a visitor can pick it here: it has an active HRT manager based at this site and isn't hidden",
      ),
  })
  .meta({ id: "SiteDepartment" });
export type SiteDepartment = z.infer<typeof SiteDepartment>;

// GET /api/sites/:id/departments: every active department, each after the
// one above it and siblings by name, so the list reads as the tree.
export const SiteDepartmentList = z
  .object({ departments: z.array(SiteDepartment) })
  .meta({ id: "SiteDepartmentList" });
export type SiteDepartmentList = z.infer<typeof SiteDepartmentList>;
