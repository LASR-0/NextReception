import { z } from "zod";
import { HomeLayout, ThemeMode } from "./kiosk-enums.js";
import { IDLE_TIMEOUT_SECONDS } from "./kiosk-config.js";
import { integerChoice, TimeOfDay } from "./shared.js";

// Kiosk sites, for admins (brief 2, C). A site is one HRT location with a
// reception iPad.

// The HRT location a site is, or could be, made from.
export const SiteLocation = z
  .object({
    id: z.number().int(),
    name: z.string(),
    state: z.string().describe("HRT's abbreviation, e.g. QLD"),
    timezone: z
      .string()
      .describe(
        "The location's IANA time zone, from its state; a new site starts with it",
      ),
    isActive: z.boolean().describe("False once HRT stops listing the location"),
  })
  .meta({ id: "SiteLocation" });
export type SiteLocation = z.infer<typeof SiteLocation>;

// One site with every setting.
export const Site = z
  .object({
    id: z.number().int(),
    location: SiteLocation,
    displayName: z.string(),
    timezone: z
      .string()
      .describe(
        "IANA time zone: times people see, and the end-of-day sign-out",
      ),
    endOfDaySignOut: TimeOfDay.describe(
      "When visitors still signed in are signed out, in the site's time zone",
    ),
    signOutReminderAt: TimeOfDay.nullable().describe(
      "When hosts whose visitor is still signed in are reminded; null is off",
    ),
    welcomeText: z.string(),
    buttonScreenText: z.string(),
    layout: HomeLayout,
    startButtonLabel: z.string(),
    themeMode: ThemeMode,
    collectionNotice: z
      .string()
      .describe("The privacy collection notice shown before signing in"),
    returningVisitorDays: z
      .number()
      .int()
      .describe("How long a returning visitor is remembered"),
    showSignOutButton: z.boolean(),
    wakeEnabled: z.boolean(),
    idleTimeoutSeconds: integerChoice(IDLE_TIMEOUT_SECONDS),
    receptionPhone: z.string().nullable(),
  })
  .meta({ id: "Site" });
export type Site = z.infer<typeof Site>;

export const SiteSummary = z
  .object({
    id: z.number().int(),
    displayName: z.string(),
    timezone: z.string(),
    location: SiteLocation,
  })
  .meta({ id: "SiteSummary" });
export type SiteSummary = z.infer<typeof SiteSummary>;

// GET /api/sites: every site, and the locations a new one can be made from.
export const SiteList = z
  .object({
    sites: z.array(SiteSummary).describe("By name"),
    locationsWithoutSite: z
      .array(SiteLocation)
      .describe(
        "Active locations with no site yet, by name: the ones a site can be made from",
      ),
  })
  .meta({ id: "SiteList" });
export type SiteList = z.infer<typeof SiteList>;

// POST /api/sites: a new site for a location, with the defaults (D55).
export const CreateSiteRequest = z
  .strictObject({
    locationId: z.number().int().positive(),
  })
  .meta({ id: "CreateSiteRequest" });
export type CreateSiteRequest = z.infer<typeof CreateSiteRequest>;
