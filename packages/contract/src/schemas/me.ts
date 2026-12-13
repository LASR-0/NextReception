import { z } from "zod";

// A site as the dashboard's site picker shows it.
export const SiteChoice = z
  .object({
    id: z.number().int(),
    displayName: z.string(),
    timezone: z.string().describe("The zone the site's times are shown in"),
  })
  .meta({ id: "SiteChoice" });
export type SiteChoice = z.infer<typeof SiteChoice>;

// GET /api/me: the staff member signed in through forward auth.
export const Me = z
  .object({
    email: z.email(),
    name: z
      .string()
      .nullable()
      .describe("Their name from HRT, or null if HRT doesn't know them"),
    isAdmin: z.boolean(),
    hasSiteRole: z
      .boolean()
      .describe(
        "A warden or super user: sees and acts on every visit at their HRT location's site",
      ),
    personId: z
      .number()
      .int()
      .nullable()
      .describe(
        "Their person in HRT, matched by email, or null if nobody active there has it",
      ),
    siteId: z
      .number()
      .int()
      .nullable()
      .describe(
        "Their HRT location's site, or null if HRT doesn't know them or their location has none",
      ),
    sites: z
      .array(SiteChoice)
      .describe(
        "Every site, by name: anyone may be responsible for a visit at any site, and each page shows only what they may see there",
      ),
  })
  .meta({ id: "Me" });
export type Me = z.infer<typeof Me>;
