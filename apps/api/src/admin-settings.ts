import type { Settings, UpdateSettingsRequest } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import {
  type SettingKey,
  readAlertEmailSetting,
  readNumberSetting,
  readOnOffSetting,
  writeSetting,
} from "./settings.js";

// The settings admins change in the dashboard (brief 3, F1; brief 4), by
// their names in the Setting table.
const KEYS = {
  visitRetentionDays: "VISIT_RETENTION_DAYS",
  photoRetentionDays: "PHOTO_RETENTION_DAYS",
  deviceOnlineMinutes: "DEVICE_ONLINE_MINUTES",
  showJobTitles: "KIOSK_SHOW_JOB_TITLES",
  alertEmails: "ALERT_EMAILS",
  deviceOfflineAlertMinutes: "DEVICE_OFFLINE_ALERT_MINUTES",
  claimLinkMinutes: "CLAIM_LINK_MINUTES",
} as const satisfies Record<keyof Settings, SettingKey>;

// A setting's value as the Setting table stores it. An address list is
// normalised (lowercased, sorted, no repeats) so an unchanged list compares
// equal.
const stored = (value: Settings[keyof Settings]): string =>
  Array.isArray(value)
    ? [...new Set(value.map((item) => item.trim().toLowerCase()))]
        .sort()
        .join(",")
    : String(value);

const FIELDS = Object.keys(KEYS) as (keyof Settings)[];

export async function readSettings(client: DatabaseClient): Promise<Settings> {
  return {
    visitRetentionDays: await readNumberSetting(
      client,
      KEYS.visitRetentionDays,
    ),
    photoRetentionDays: await readNumberSetting(
      client,
      KEYS.photoRetentionDays,
    ),
    deviceOnlineMinutes: await readNumberSetting(
      client,
      KEYS.deviceOnlineMinutes,
    ),
    showJobTitles: await readOnOffSetting(client, KEYS.showJobTitles),
    alertEmails: await readAlertEmailSetting(client),
    deviceOfflineAlertMinutes: await readNumberSetting(
      client,
      KEYS.deviceOfflineAlertMinutes,
    ),
    claimLinkMinutes: await readNumberSetting(client, KEYS.claimLinkMinutes),
  };
}

// Changes the settings sent, recording one audit event for each that
// changed, with its old and new values. Sending what's already set changes
// nothing and records nothing. Records already written keep the deleteAfter
// they were given: a retention change applies from then on.
export async function updateSettings(
  db: Database,
  update: UpdateSettingsRequest,
  actor: string,
): Promise<Settings> {
  return db.$transaction(async (tx) => {
    const current = await readSettings(tx);
    for (const field of FIELDS) {
      const value = update[field];
      if (value === undefined) continue;
      const from = stored(current[field]);
      const to = stored(value);
      if (to === from) continue;
      const key = KEYS[field];
      await writeSetting(tx, key, to, actor);
      await recordAudit(tx, {
        actor,
        action: "setting.updated",
        entity: "Setting",
        entityId: key,
        summary: `${key} changed from ${from === "" ? "(empty)" : from} to ${to === "" ? "(empty)" : to}`,
        // An address list goes in as its stored text: details hold plain
        // values only.
        details: Array.isArray(value)
          ? { from, to }
          : { from: current[field] as number | boolean, to: value },
      });
    }
    return readSettings(tx);
  });
}
