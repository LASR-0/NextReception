import { Me } from "@nextreception/contract";
import { Router } from "express";
import { personForEmail } from "../claims.js";
import type { Database } from "../db.js";
import { staffOf } from "../identity.js";
import { siteClock } from "../publish.js";
import { sendValid } from "../respond.js";

// GET /api/me: who is signed in, for the dashboard's frame (brief 5, A3).
// Any staff member may ask. Their roles; their person in HRT, matched by
// email as everywhere else (the override, else HRT's rule), and that
// person's location's site, where the site picker starts; and every site to
// pick from, in the time zone it runs by. The name comes from forward auth.
export function meRoutes(db: Database): Router {
  const router = Router();
  router.get("/me", async (_req, res) => {
    const staff = staffOf(res);
    const personId = await personForEmail(db, staff.email);
    const person =
      personId === null
        ? null
        : await db.person.findUnique({
            where: { id: personId },
            select: {
              location: { select: { site: { select: { id: true } } } },
            },
          });
    const saved = await db.site.findMany({
      select: { id: true, displayName: true },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
    });
    // Each site's zone as published, which its day runs by (the end-of-day
    // sign-out, the reminder, the visit list), not one saved and not yet
    // published.
    const sites = await Promise.all(
      saved.map(async (site) => ({
        ...site,
        timezone: (await siteClock(db, site.id)).timezone,
      })),
    );
    sendValid(res, Me, {
      email: staff.email,
      name: staff.name,
      isAdmin: staff.isAdmin,
      hasSiteRole: staff.hasSiteRole,
      personId,
      siteId: person?.location.site?.id ?? null,
      sites,
    });
  });
  return router;
}
