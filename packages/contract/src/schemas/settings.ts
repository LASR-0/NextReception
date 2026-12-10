import { z } from "zod";

// The settings admins can change in the dashboard (brief 3, F1): the
// retention periods (D64, D74), when an iPad counts as online (D77),
// whether the kiosk's host search shows job titles (D78, lead 6), and brief
// 4's: who gets admin alerts (D92), when a quiet iPad is emailed about
// (D95) and how long a claim link works (D99).
// The rest of the Setting table (the email domain, the states' time zones)
// is filled from the environment at first start, and the sync's last run
// is the API's own.

// Each setting's allowed range. The API checks stored values against the
// same ranges.
export const SETTING_LIMITS = {
  visitRetentionDays: { min: 1, max: 3650 },
  photoRetentionDays: { min: 1, max: 3650 },
  deviceOnlineMinutes: { min: 2, max: 60 },
  deviceOfflineAlertMinutes: { min: 5, max: 1440 },
  claimLinkMinutes: { min: 15, max: 1440 },
  // How many addresses may get admin alerts.
  alertEmails: { max: 20 },
} as const;

const whole = (limits: { min: number; max: number }, description: string) =>
  z.number().int().min(limits.min).max(limits.max).describe(description);

const fields = {
  visitRetentionDays: whole(
    SETTING_LIMITS.visitRetentionDays,
    "How many days a visit and its answers are kept after sign-in. A change applies to visits signed in from then on",
  ),
  photoRetentionDays: whole(
    SETTING_LIMITS.photoRetentionDays,
    "How many days a visitor's photo is kept after it's taken, even when a returning visitor uses it again. A change applies to photos taken from then on",
  ),
  deviceOnlineMinutes: whole(
    SETTING_LIMITS.deviceOnlineMinutes,
    "A kiosk iPad counts as online while it has checked in within this many minutes; it checks in about once a minute",
  ),
  showJobTitles: z
    .boolean()
    .describe(
      "Whether the kiosk's host search shows each person's job title from HRT, under their name",
    ),
  alertEmails: z
    .array(z.email().max(254))
    .max(SETTING_LIMITS.alertEmails.max)
    .describe(
      "Who gets admin alerts by email (a failed sync, a failed backup, emails failing, a visit that reached nobody, a quiet iPad). Empty: the admins",
    ),
  deviceOfflineAlertMinutes: whole(
    SETTING_LIMITS.deviceOfflineAlertMinutes,
    "After this many minutes without a check-in, the alert recipients are emailed about the iPad, once per outage",
  ),
  claimLinkMinutes: whole(
    SETTING_LIMITS.claimLinkMinutes,
    "How many minutes the Claim link in an arrival email works. A change applies to emails sent from then on",
  ),
};

// GET /api/settings, and what PATCH answers with.
export const Settings = z.object(fields).meta({ id: "Settings" });
export type Settings = z.infer<typeof Settings>;

// PATCH /api/settings: the settings to change, each optional; anything left
// out stays as it is.
export const UpdateSettingsRequest = z
  .strictObject(fields)
  .partial()
  .meta({ id: "UpdateSettingsRequest" });
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequest>;
