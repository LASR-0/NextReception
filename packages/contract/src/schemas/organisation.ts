import { z } from "zod";

// GET /api/organisation: the name and logo the dashboard header shows, from
// the deployment's settings.
export const Organisation = z
  .object({
    name: z.string().min(1),
    logoUrl: z
      .string()
      .startsWith("/")
      .nullable()
      .describe(
        "Where to fetch the logo, on this server; null when none is set",
      ),
  })
  .meta({ id: "Organisation" });
export type Organisation = z.infer<typeof Organisation>;
