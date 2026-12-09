import type { Settings, UpdateSettingsRequest } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import {
  type SettingKey,
  readNumberSetting,
  readOnOffSetting,
  writeSetting,
} from "./settings.js";

// The settings admins change in the dashboard (brief 3, F1), by their
// names in the Setting table.
const KEYS = {
  visitRetentionDays: "VISIT_RETENTION_DAYS",
  photoRetentionDays: "PHOTO_RETENTION_DAYS",
  deviceOnlineMinutes: "DEVICE_ONLINE_MINUTES",
  showJobTitles: "KIOSK_SHOW_JOB_TITLES",
} as const satisfies Record<keyof Settings, SettingKey>;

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
      if (value === undefined || value === current[field]) continue;
      const key = KEYS[field];
      await writeSetting(tx, key, String(value), actor);
      await recordAudit(tx, {
        actor,
        action: "setting.updated",
        entity: "Setting",
        entityId: key,
        summary: `${key} changed from ${String(current[field])} to ${String(value)}`,
        details: { from: current[field], to: value },
      });
    }
    return readSettings(tx);
  });
}
