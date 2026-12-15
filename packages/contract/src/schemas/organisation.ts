import { z } from "zod";

// GET /api/organisation: the name and logo the dashboard header shows, and
// what its Sign out button does, from the deployment's settings.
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
    signOutUrl: z
      .string()
      .nullable()
      .describe(
        "Where Sign out goes, the forward-auth service's sign-out address: a path on this server or an https URL; null when none is set",
      ),
    signOutClearsCookies: z
      .boolean()
      .default(false)
      .describe(
        "Sign out first sends POST /api/sign-out, which clears the forward-auth service's session cookies, then goes to signOutUrl or the start. With this false and no signOutUrl, there's no button",
      ),
  })
  .meta({ id: "Organisation" });
export type Organisation = z.infer<typeof Organisation>;
