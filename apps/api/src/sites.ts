import type { Site, SiteList, SiteLocation } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";

// Kiosk sites (brief 2, C): one per HRT location with a reception iPad.

// A new site's settings (D46, D47, D55), before an admin changes them. The
// name and time zone come from its location.
export const NEW_SITE_DEFAULTS = {
  endOfDaySignOut: "23:59",
  // No reminder until a site sets one.
  signOutReminderAt: null,
  // Empty until an admin writes them.
  welcomeText: "",
  buttonScreenText: "",
  startButtonLabel: "",
  collectionNotice: "",
  layout: "LOGO_TEXT",
  themeMode: "LIGHT",
  returningVisitorDays: 90,
  showSignOutButton: true,
  wakeEnabled: true,
  idleTimeoutSeconds: 30,
  receptionPhone: null,
} as const satisfies Partial<Prisma.SiteUncheckedCreateInput>;

type LocationRow = Prisma.LocationGetPayload<object>;
type SiteRow = Prisma.SiteGetPayload<{ include: { location: true } }>;

const toLocation = (location: LocationRow): SiteLocation => ({
  id: location.id,
  name: location.name,
  state: location.state,
  timezone: location.timezone,
  isActive: location.isActive,
});

export const toSite = (site: SiteRow): Site => ({
  id: site.id,
  location: toLocation(site.location),
  displayName: site.displayName,
  timezone: site.timezone,
  endOfDaySignOut: site.endOfDaySignOut,
  signOutReminderAt: site.signOutReminderAt,
  welcomeText: site.welcomeText,
  buttonScreenText: site.buttonScreenText,
  layout: site.layout,
  startButtonLabel: site.startButtonLabel,
  themeMode: site.themeMode,
  collectionNotice: site.collectionNotice,
  returningVisitorDays: site.returningVisitorDays,
  showSignOutButton: site.showSignOutButton,
  wakeEnabled: site.wakeEnabled,
  idleTimeoutSeconds: site.idleTimeoutSeconds,
  receptionPhone: site.receptionPhone,
});

// Every site, and the active locations with none, each by name.
export async function listSites(db: Database): Promise<SiteList> {
  const [sites, locations] = await Promise.all([
    db.site.findMany({
      include: { location: true },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
    }),
    db.location.findMany({
      where: { isActive: true, site: null },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);
  return {
    sites: sites.map((site) => ({
      id: site.id,
      displayName: site.displayName,
      timezone: site.timezone,
      location: toLocation(site.location),
    })),
    locationsWithoutSite: locations.map(toLocation),
  };
}

const locationProblem = (
  code: "bad_request" | "conflict",
  rule: string,
  message: string,
) => new HttpError(code, message, [{ path: "locationId", rule }]);

// A new site for an active location that has none, with the defaults, and
// its audit event, in one transaction.
export async function createSite(
  db: Database,
  locationId: number,
  actor: string,
): Promise<Site> {
  try {
    return await db.$transaction(async (tx) => {
      const location = await tx.location.findUnique({
        where: { id: locationId },
        include: { site: { select: { id: true } } },
      });
      // Locations the sync leaves out (D40) have no row at all.
      if (location === null) {
        throw locationProblem(
          "bad_request",
          "location_not_found",
          "There's no HRT location with that id.",
        );
      }
      if (!location.isActive) {
        throw locationProblem(
          "bad_request",
          "location_inactive",
          "That location is no longer active in HRT, so it can't have a site.",
        );
      }
      if (location.site !== null) throw alreadyHasSite();

      const site = await tx.site.create({
        data: {
          ...NEW_SITE_DEFAULTS,
          locationId,
          displayName: location.name,
          timezone: location.timezone,
        },
        include: { location: true },
      });
      await recordAudit(tx, {
        actor,
        action: "site.created",
        entity: "Site",
        entityId: site.id,
        summary: `Site "${site.displayName}" created`,
        details: { locationId, timezone: site.timezone },
      });
      return toSite(site);
    });
  } catch (error) {
    // Two requests at once for the same location: the unique index decides.
    if (isUniqueViolation(error)) throw alreadyHasSite();
    throw error;
  }
}

const alreadyHasSite = () =>
  locationProblem(
    "conflict",
    "location_has_site",
    "That location already has a site.",
  );

const isUniqueViolation = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "P2002";
