import { z } from "zod";
import { PersonSummary } from "./person.js";

// GET /api/routing-warnings (brief 4, C3), admins only: where routing would
// reach nobody now, for brief 5's People and Kiosk setup pages. Worked out
// from HRT's people as synced, today's away periods and each site's
// published setup, as the emails themselves are (D88).

// A person in a warning, with the site their HRT location is, where the
// dashboard opens them (brief 5, I1).
export const WarnedPerson = PersonSummary.extend({
  siteId: z
    .number()
    .int()
    .nullable()
    .describe("The site at their HRT location; null if it has none"),
}).meta({ id: "WarnedPerson" });
export type WarnedPerson = z.infer<typeof WarnedPerson>;

export const BackupLoop = z
  .object({
    people: z
      .array(WarnedPerson)
      .describe(
        "Each person's backup is the next one's, and the last one's is the first",
      ),
  })
  .meta({ id: "BackupLoop" });

export const RoutingDeadEnd = z
  .object({
    person: WarnedPerson,
    reason: z
      .string()
      .describe(
        "Why they can't be told now: away, no longer active in HRT, or no email address",
      ),
  })
  .meta({ id: "RoutingDeadEnd" });

export const ButtonRoutingWarning = z
  .object({
    siteId: z.number().int(),
    siteName: z.string(),
    buttonId: z.number().int(),
    label: z.string(),
    problem: z
      .enum(["REACHES_NOBODY", "FALLBACK_REACHES_NOBODY"])
      .describe(
        "REACHES_NOBODY: the button's own people (a notify button, or a delivery to dispatch) can't be told now, nor its fallback group. FALLBACK_REACHES_NOBODY: nobody in its fallback group can be told now (it may have none), so a host who can't be reached means nobody is told",
      ),
  })
  .meta({ id: "ButtonRoutingWarning" });

export const DepartmentRoutingWarning = z
  .object({
    siteId: z.number().int(),
    siteName: z.string(),
    departmentId: z.number().int(),
    name: z.string(),
  })
  .meta({ id: "DepartmentRoutingWarning" });

export const RoutingWarnings = z
  .object({
    loops: z
      .array(BackupLoop)
      .describe("Backup chains that come back round to where they started"),
    deadEnds: z
      .array(RoutingDeadEnd)
      .describe(
        "People who can't be told now and whose backup chain reaches nobody",
      ),
    buttons: z
      .array(ButtonRoutingWarning)
      .describe("Published buttons that could reach nobody now"),
    departments: z
      .array(DepartmentRoutingWarning)
      .describe(
        "Departments on a kiosk whose managers at the site can't be told now, even down their chains; a visitor who picks one goes to the button's fallback group",
      ),
  })
  .meta({ id: "RoutingWarnings" });
export type RoutingWarnings = z.infer<typeof RoutingWarnings>;
