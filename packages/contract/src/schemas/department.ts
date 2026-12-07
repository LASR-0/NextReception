import { z } from "zod";
import { PersonSummary } from "./person.js";

// Where a department's contacts at a site come from: the site's own list,
// or, with none set, the department's managers in HRT.
export const ContactSource = z
  .enum(["CUSTOM", "HRT_MANAGERS"])
  .meta({ id: "ContactSource" });
export type ContactSource = z.infer<typeof ContactSource>;

// A department as a site's Department contacts page shows it (brief 2, E1).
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
      .describe("Left off this site's kiosk (D48); still listed here"),
    contactSource: ContactSource,
    contacts: z
      .array(PersonSummary)
      .describe(
        "Who is emailed when a visitor picks it, by name; none means the button's fallback group",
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
