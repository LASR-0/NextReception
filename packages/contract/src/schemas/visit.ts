import { z } from "zod";

// Visits (brief 3), matching the database's enums (apps/api's
// schema.prisma; a test there keeps the two the same).

// Whether a visitor is still on site. The evacuation list is every visit at
// a site that is SIGNED_IN.
export const VisitStatus = z
  .enum(["SIGNED_IN", "SIGNED_OUT"])
  .meta({ id: "VisitStatus" });
export type VisitStatus = z.infer<typeof VisitStatus>;

// How a visit ended: KIOSK, by the visitor; HOST_LINK, by a host from an
// email; DASHBOARD, by staff in the dashboard; VISIT_WINDOW, at the end of
// the window the host set; END_OF_DAY, by the site's end-of-day sign-out.
export const SignOutMethod = z
  .enum(["KIOSK", "HOST_LINK", "DASHBOARD", "VISIT_WINDOW", "END_OF_DAY"])
  .meta({ id: "SignOutMethod" });
export type SignOutMethod = z.infer<typeof SignOutMethod>;
