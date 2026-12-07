import type {
  Site,
  SiteList,
  SiteLocation,
  UpdateSiteRequest,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import { publishState } from "./publish.js";

// Kiosk sites (brief 2, C): one per HRT location with a reception iPad.

// A new site's settings (D46, D47, D55), before an admin changes them. The
// name and time zone come from its location.
export const NEW_SITE_DEFAULTS = {
  endOfDaySignOut: "23:59",
  // No reminder until a site sets one.
  signOutReminderAt: null,
  // Visits end at the end-of-day sign-out until a site sets one (D79).
  workdayEndsAt: null,
  // Empty until an admin writes them.
  welcomeText: "",
  buttonScreenText: "",
  startButtonLabel: "",
  collectionNotice: "",
  layout: "LOGO_TEXT",
  themeMode: "LIGHT",
  // Six months (D64, replacing D55's 90 days).
  returningVisitorDays: 183,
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

// A site, with what it says about publishing (D59), read through `client`
// (the transaction's, inside one).
export const toSite = async (
  client: DatabaseClient,
  site: SiteRow,
): Promise<Site> => ({
  id: site.id,
  location: toLocation(site.location),
  displayName: site.displayName,
  timezone: site.timezone,
  endOfDaySignOut: site.endOfDaySignOut,
  signOutReminderAt: site.signOutReminderAt,
  workdayEndsAt: site.workdayEndsAt,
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
  ...(await publishState(client, site.id)),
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
      return toSite(tx, site);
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

const noSite = () =>
  new HttpError("not_found", "There's no site with that id.");

// One site with every setting.
export async function getSite(db: DatabaseClient, id: number): Promise<Site> {
  const site = await db.site.findUnique({
    where: { id },
    include: { location: true },
  });
  if (site === null) throw noSite();
  return toSite(db, site);
}

// Changes the settings sent, with the rules no single field can check, and
// records one audit event naming the fields that changed. Sending what's
// already saved changes nothing and records nothing. Two admins saving at
// once: the last save wins, and the log shows both (D53).
export async function updateSite(
  db: Database,
  id: number,
  update: UpdateSiteRequest,
  actor: string,
): Promise<Site> {
  return db.$transaction(async (tx) => {
    const site = await tx.site.findUnique({
      where: { id },
      include: { location: true },
    });
    if (site === null) throw noSite();

    const changed = (Object.keys(update) as (keyof UpdateSiteRequest)[]).filter(
      (field) => update[field] !== site[field],
    );
    if (changed.length === 0) return toSite(tx, site);

    // A site keeps at least one way to sign out (D46): the home screen's
    // button, or an active SIGN_OUT button.
    if (changed.includes("showSignOutButton") && !update.showSignOutButton) {
      const signOutButtons = await tx.button.count({
        where: { siteId: id, type: "SIGN_OUT", isActive: true },
      });
      if (signOutButtons === 0) {
        throw new HttpError(
          "bad_request",
          "Visitors need a way to sign out. Add a Sign out button before hiding the one on the home screen.",
          [{ path: "showSignOutButton", rule: "needs_a_way_to_sign_out" }],
        );
      }
    }

    const saved = await tx.site.update({
      where: { id },
      data: Object.fromEntries(changed.map((field) => [field, update[field]])),
      include: { location: true },
    });
    await recordAudit(tx, {
      actor,
      action: "site.updated",
      entity: "Site",
      entityId: id,
      summary: `Site "${saved.displayName}" changed: ${changed.join(", ")}`,
      details: { fields: changed.join(", ") },
    });
    return toSite(tx, saved);
  });
}

// Deletes a site that has no visits or returning visitors on record (brief
// 3, A3: they stay until retention deletes them), no buttons, active or not
// (brief 2, C3), and no devices, paired or not (brief 3, A1), with what's
// only its own: its department contacts, hidden departments and published
// setup.
export async function deleteSite(
  db: Database,
  id: number,
  actor: string,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const site = await tx.site.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            buttons: true,
            devices: true,
            visits: true,
            visitors: true,
          },
        },
      },
    });
    if (site === null) throw noSite();
    // First, as nobody can clear them: the other two only wait on an admin.
    if (site._count.visits + site._count.visitors > 0) {
      throw new HttpError(
        "conflict",
        "This site has visits on record. It can be deleted once they've all reached the end of their retention.",
        [{ path: "", rule: "site_has_visits" }],
      );
    }
    const stillHas = (
      count: number,
      one: string,
      many: string,
      rule: string,
    ) => {
      if (count === 0) return;
      throw new HttpError(
        "conflict",
        `This site still has ${String(count)} ${count === 1 ? one : many}. Delete ${count === 1 ? "it" : "them"} first.`,
        [{ path: "", rule }],
      );
    };
    stillHas(site._count.buttons, "button", "buttons", "site_has_buttons");
    stillHas(site._count.devices, "device", "devices", "site_has_devices");

    const contacts = await tx.departmentContact.deleteMany({
      where: { siteId: id },
    });
    const hidden = await tx.siteHiddenDepartment.deleteMany({
      where: { siteId: id },
    });
    const published = await tx.publishedSiteSetup.deleteMany({
      where: { siteId: id },
    });
    await tx.site.delete({ where: { id } });
    await recordAudit(tx, {
      actor,
      action: "site.deleted",
      entity: "Site",
      entityId: id,
      summary: `Site "${site.displayName}" deleted`,
      details: {
        locationId: site.locationId,
        departmentContacts: contacts.count,
        hiddenDepartments: hidden.count,
        wasPublished: published.count > 0,
      },
    });
  });
}
