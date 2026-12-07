import { z } from "zod";
import { HomeLayout, ThemeMode } from "./kiosk-enums.js";
import { IDLE_TIMEOUT_SECONDS } from "./kiosk-config.js";
import { integerChoice, plainText, TimeOfDay, TimeZone } from "./shared.js";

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
    workdayEndsAt: TimeOfDay.nullable().describe(
      "When the working day ends: a visit's window ends then if its button sets no length; null for the end-of-day sign-out (D79)",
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
    publishedAt: z.iso
      .datetime()
      .nullable()
      .describe(
        "When its setup was last published to the kiosk (D59); null if never",
      ),
    publishedBy: z
      .string()
      .nullable()
      .describe("The admin who published it; null if never"),
    hasUnpublishedChanges: z
      .boolean()
      .describe(
        "Its setup differs from what's published; true until it's first published",
      ),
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

// The length limits on a site's text, in characters, after trimming. Sized
// for where each is shown: one line on the kiosk, except the notice.
export const SITE_TEXT_LIMITS = {
  displayName: 60,
  welcomeText: 80,
  buttonScreenText: 120,
  startButtonLabel: 30,
  collectionNotice: 2000,
  receptionPhone: 20,
} as const;

// A phone number as people write it: digits, spaces, brackets and dashes,
// with an optional + first, and 6 to 15 digits in all.
const PhoneNumber = plainText({ max: SITE_TEXT_LIMITS.receptionPhone }).refine(
  (value) => {
    const digits = value.replace(/\D/g, "").length;
    return /^\+?[\d ()-]+$/.test(value) && digits >= 6 && digits <= 15;
  },
  {
    error:
      "A phone number has 6 to 15 digits, with spaces, brackets or dashes if you like, e.g. 07 1234 5678.",
    params: { rule: "phone_number" },
  },
);

// A site's settings, all of them: what an admin can change. Text is
// trimmed; a field that can be off or empty (the reminder, the reception
// phone) is null for none. The setup file (F2) takes them all.
export const SiteSettingsInput = z.strictObject({
  displayName: plainText({ max: SITE_TEXT_LIMITS.displayName }).min(1),
  timezone: TimeZone,
  endOfDaySignOut: TimeOfDay,
  signOutReminderAt: TimeOfDay.nullable(),
  workdayEndsAt: TimeOfDay.nullable(),
  welcomeText: plainText({ max: SITE_TEXT_LIMITS.welcomeText }),
  buttonScreenText: plainText({ max: SITE_TEXT_LIMITS.buttonScreenText }),
  layout: HomeLayout,
  startButtonLabel: plainText({ max: SITE_TEXT_LIMITS.startButtonLabel }),
  themeMode: ThemeMode,
  collectionNotice: plainText({
    max: SITE_TEXT_LIMITS.collectionNotice,
    multiline: true,
  }),
  returningVisitorDays: z.number().int().min(1).max(365),
  showSignOutButton: z
    .boolean()
    .describe(
      "Can only be turned off while the site has an active SIGN_OUT button (rule needs_a_way_to_sign_out)",
    ),
  wakeEnabled: z.boolean(),
  idleTimeoutSeconds: integerChoice(IDLE_TIMEOUT_SECONDS),
  receptionPhone: PhoneNumber.nullable(),
});
export type SiteSettingsInput = z.infer<typeof SiteSettingsInput>;

// PATCH /api/sites/:id: the settings to change, each optional; anything left
// out stays as it is.
export const UpdateSiteRequest = SiteSettingsInput.partial().meta({
  id: "UpdateSiteRequest",
});
export type UpdateSiteRequest = z.infer<typeof UpdateSiteRequest>;
