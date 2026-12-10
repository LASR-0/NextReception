import { SETTING_LIMITS } from "@nextreception/contract";
import { z } from "zod";
import { ConfigError } from "./config.js";
import type { Database, DatabaseClient } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";
import type { Logger } from "./logger.js";
import { timeZoneNamed } from "./time-zone.js";

// Settings an admin can change while the API runs, stored in the Setting
// table; admin-settings.ts serves the ones the dashboard changes. Deployment settings that need a restart
// (ports, headers, secrets) stay in config.ts.
//
// AssetCheckout's pattern: each setting is filled from the environment
// variable of the same name the first time the API starts. After that the
// database wins, so a deploy never overwrites an admin's change. A setting
// with no default must get a value one way or the other, or the API won't
// start.

interface SettingDefinition {
  description: string;
  // Checks a value and gives its normalised form, the one that's stored.
  schema: z.ZodType<string, string>;
  // Stored when the environment doesn't set one; null when there's no
  // sensible default, so the deployment must.
  defaultValue: string | null;
  // False for a setting the API writes itself (the last sync time), which
  // the environment can't set.
  fromEnvironment?: false;
}

// A domain name like example.org: lowercase letters, digits and hyphens in
// dot-separated parts, with at least one dot.
const DOMAIN =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const domain = (key: string) =>
  z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .pipe(z.string().regex(DOMAIN, `${key} must be a domain like example.org`));

// A JSON object from each state, as HRT writes it, to its IANA time zone,
// e.g. {"QLD":"Australia/Brisbane"}. Stored with the states in capitals and
// in order, so the same map is always the same text.
const stateTimeZones = (key: string) =>
  z.string().transform((value, ctx) => {
    const problem = `${key} must be a JSON object from each state to a time zone, like {"QLD":"Australia/Brisbane"}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    const entries = Object.entries(parsed);
    if (entries.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: `${key} must list at least one state`,
      });
      return z.NEVER;
    }
    const map: Record<string, string> = {};
    for (const [rawState, rawZone] of entries) {
      const state = rawState.trim().toUpperCase();
      const zone =
        typeof rawZone === "string" ? timeZoneNamed(rawZone.trim()) : null;
      if (state === "" || state.length > 50) {
        ctx.addIssue({
          code: "custom",
          message: `${key} has a state name that's empty or too long`,
        });
        return z.NEVER;
      }
      if (zone === null) {
        ctx.addIssue({
          code: "custom",
          message: `${key} gives ${state} a time zone that doesn't exist`,
        });
        return z.NEVER;
      }
      if (state in map) {
        ctx.addIssue({
          code: "custom",
          message: `${key} lists ${state} twice`,
        });
        return z.NEVER;
      }
      map[state] = zone;
    }
    const sorted = Object.fromEntries(
      Object.entries(map).sort(([a], [b]) => a.localeCompare(b)),
    );
    return JSON.stringify(sorted);
  });

// An instant as ISO 8601 text, or "" for never.
const instantOrNever = (key: string) =>
  z
    .string()
    .refine(
      (value) => value === "" || z.iso.datetime().safeParse(value).success,
      `${key} must be an ISO 8601 time or empty`,
    );

// A whole number from min to max, stored without spaces or leading zeros.
const wholeNumber = (
  key: string,
  { min, max }: { readonly min: number; readonly max: number },
) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .regex(/^\d+$/, `${key} must be a whole number`)
        .transform(Number)
        .pipe(
          z
            .number()
            .min(min, `${key} must be at least ${String(min)}`)
            .max(max, `${key} must be at most ${String(max)}`),
        )
        .transform(String),
    );

// Comma-separated email addresses, stored trimmed, lowercased, sorted and
// without repeats, so the same list is always the same text. Empty is
// allowed: a setting that takes it says what it means.
const emailListOrEmpty = (key: string, max: number) =>
  z.string().transform((value, ctx) => {
    const given = value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item !== "");
    // Numbered as written, so the message points at the right one.
    for (const [index, item] of given.entries()) {
      if (!z.email().max(254).safeParse(item).success) {
        ctx.addIssue({
          code: "custom",
          message: `${key} item ${String(index + 1)} isn't an email address`,
        });
        return z.NEVER;
      }
    }
    const items = [...new Set(given)].sort();
    if (items.length > max) {
      ctx.addIssue({
        code: "custom",
        message: `${key} can list at most ${String(max)} addresses`,
      });
      return z.NEVER;
    }
    return items.join(",");
  });

// On or off, stored as "true" or "false".
const onOff = (key: string) =>
  z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .pipe(z.enum(["true", "false"], `${key} must be true or false`));

// Australia's states and territories, as HRT abbreviates them.
const AUSTRALIAN_STATE_TIME_ZONES = JSON.stringify({
  ACT: "Australia/Sydney",
  NSW: "Australia/Sydney",
  NT: "Australia/Darwin",
  QLD: "Australia/Brisbane",
  SA: "Australia/Adelaide",
  TAS: "Australia/Hobart",
  VIC: "Australia/Melbourne",
  WA: "Australia/Perth",
});

export const SETTINGS = {
  EMAIL_DOMAIN: {
    description:
      "The domain of staff email addresses. The HRT sync gives each person firstname.lastname@ this domain, unless their email is overridden.",
    schema: domain("EMAIL_DOMAIN"),
    defaultValue: null,
  },
  STATE_TIME_ZONES: {
    description:
      "Each HRT state's time zone. The HRT sync gives every location the zone for its state; a location whose state isn't listed is left out, with its people.",
    schema: stateTimeZones("STATE_TIME_ZONES"),
    defaultValue: AUSTRALIAN_STATE_TIME_ZONES,
  },
  // Retention (data model rule 5): each record gets its deleteAfter from
  // these when it's written, and brief 7's job deletes it then. Placeholders
  // until the privacy owner confirms the periods (D74).
  VISIT_RETENTION_DAYS: {
    description:
      "How many days a visit and its answers are kept after sign-in.",
    schema: wholeNumber(
      "VISIT_RETENTION_DAYS",
      SETTING_LIMITS.visitRetentionDays,
    ),
    defaultValue: "365",
  },
  PHOTO_RETENTION_DAYS: {
    description:
      "How many days a visitor's photo is kept after it's taken, even when a returning visitor uses it again. A returning visitor whose photo has gone is asked for a new one.",
    schema: wholeNumber(
      "PHOTO_RETENTION_DAYS",
      SETTING_LIMITS.photoRetentionDays,
    ),
    defaultValue: "183",
  },
  DEVICE_ONLINE_MINUTES: {
    description:
      "A kiosk iPad counts as online while it has checked in within this many minutes; it checks in about once a minute.",
    schema: wholeNumber(
      "DEVICE_ONLINE_MINUTES",
      SETTING_LIMITS.deviceOnlineMinutes,
    ),
    defaultValue: "3",
  },
  // Brief 4's: admin alerts (D92), the offline-device email (D95), and how
  // long a Claim link works (D99).
  ALERT_EMAILS: {
    description:
      "Who gets admin alerts by email, as comma-separated addresses. Empty means the admins (ADMIN_EMAILS).",
    schema: emailListOrEmpty("ALERT_EMAILS", SETTING_LIMITS.alertEmails.max),
    defaultValue: "",
  },
  DEVICE_OFFLINE_ALERT_MINUTES: {
    description:
      "After this many minutes without a check-in, the alert recipients are emailed about a kiosk iPad, once per outage.",
    schema: wholeNumber(
      "DEVICE_OFFLINE_ALERT_MINUTES",
      SETTING_LIMITS.deviceOfflineAlertMinutes,
    ),
    defaultValue: "15",
  },
  CLAIM_LINK_MINUTES: {
    description: "How many minutes the Claim link in an arrival email works.",
    schema: wholeNumber("CLAIM_LINK_MINUTES", SETTING_LIMITS.claimLinkMinutes),
    defaultValue: "180",
  },
  KIOSK_SHOW_JOB_TITLES: {
    description:
      "Whether the kiosk's host search shows each person's job title from HRT, under their name.",
    schema: onOff("KIOSK_SHOW_JOB_TITLES"),
    defaultValue: "true",
  },
  HRT_LAST_SYNC_SUCCEEDED_AT: {
    description:
      "When the HRT sync last succeeded (written by the sync; empty until then). The daily schedule runs a sync at startup when this is over 24 hours old.",
    schema: instantOrNever("HRT_LAST_SYNC_SUCCEEDED_AT"),
    defaultValue: "",
    fromEnvironment: false,
  },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTINGS;

const KEYS = Object.keys(SETTINGS) as SettingKey[];

// An empty variable counts as unset, as in config.ts.
const fromEnvironment = (env: NodeJS.ProcessEnv, key: SettingKey) => {
  const definition: SettingDefinition = SETTINGS[key];
  if (definition.fromEnvironment === false) return undefined;
  const raw = env[key];
  return raw === undefined || raw.trim() === "" ? undefined : raw;
};

// A value checked against its setting's rule: the normalised value, or the
// rule it broke (never the value itself).
type Checked = { ok: true; value: string } | { ok: false; problem: string };

function check(key: SettingKey, value: string): Checked {
  const result = SETTINGS[key].schema.safeParse(value);
  return result.success
    ? { ok: true, value: result.data }
    : {
        ok: false,
        problem: result.error.issues[0]?.message ?? `${key} isn't valid`,
      };
}

// Whether a value from the environment is, once normalised, the stored one.
function matches(key: SettingKey, given: string, stored: string): boolean {
  const checked = check(key, given);
  return checked.ok && checked.value === stored;
}

// At startup, before the API serves: checks every stored setting, and fills
// any missing one from the environment or its default. Every problem is
// listed at once, as a ConfigError, and then nothing is written.
export async function seedSettings(
  db: Database,
  env: NodeJS.ProcessEnv,
  logger: Logger,
): Promise<void> {
  const stored = new Map(
    (await db.setting.findMany()).map((row) => [row.key, row.value]),
  );
  const problems: string[] = [];
  const toFill: { key: SettingKey; value: string; updatedBy: string }[] = [];

  for (const key of KEYS) {
    const current = stored.get(key);
    const given = fromEnvironment(env, key);

    if (current !== undefined) {
      const checked = check(key, current);
      if (!checked.ok) {
        problems.push(`${checked.problem} (the value in the database)`);
      } else if (given !== undefined && !matches(key, given, current)) {
        logger.info("Setting kept from the database, not the environment", {
          setting: key,
        });
      }
      continue;
    }

    const source = given ?? SETTINGS[key].defaultValue;
    if (source === null) {
      problems.push(`${key} is required`);
      continue;
    }
    const checked = check(key, source);
    if (!checked.ok) {
      problems.push(checked.problem);
      continue;
    }
    toFill.push({
      key,
      value: checked.value,
      updatedBy: given === undefined ? "default" : "environment",
    });
  }

  if (problems.length > 0) throw new ConfigError(problems);
  await db.$transaction(toFill.map((data) => db.setting.create({ data })));
  for (const { key, updatedBy } of toFill) {
    logger.info("Setting filled in", { setting: key, from: updatedBy });
  }
}

// A setting's current value. seedSettings has checked every one, so a
// missing or invalid value here is a bug, not a configuration problem.
export async function readSetting(
  db: DatabaseClient,
  key: SettingKey,
): Promise<string> {
  const row = await db.setting.findUnique({ where: { key } });
  if (row === null) throw new Error(`Setting ${key} has no value`);
  const checked = check(key, row.value);
  if (!checked.ok) throw new Error(checked.problem);
  return checked.value;
}

// Changes a setting, checked against its rule. Pass a transaction to change
// it together with other writes. `updatedBy` is a staff member's email, or
// "system".
export async function writeSetting(
  client: Database | Prisma.TransactionClient,
  key: SettingKey,
  value: string,
  updatedBy: string,
): Promise<void> {
  const checked = check(key, value);
  if (!checked.ok) throw new Error(checked.problem);
  await client.setting.update({
    where: { key },
    data: { value: checked.value, updatedBy },
  });
}

// A whole-number setting, as a number.
export async function readNumberSetting(
  db: DatabaseClient,
  key:
    | "VISIT_RETENTION_DAYS"
    | "PHOTO_RETENTION_DAYS"
    | "DEVICE_ONLINE_MINUTES"
    | "DEVICE_OFFLINE_ALERT_MINUTES"
    | "CLAIM_LINK_MINUTES",
): Promise<number> {
  return Number(await readSetting(db, key));
}

// The addresses set to get admin alerts, as stored: empty means the admins,
// which the caller knows from its configuration.
export async function readAlertEmailSetting(
  db: DatabaseClient,
): Promise<string[]> {
  const value = await readSetting(db, "ALERT_EMAILS");
  return value === "" ? [] : value.split(",");
}

// Who gets admin alerts: the addresses set, else the admins.
export async function readAlertRecipients(
  db: DatabaseClient,
  adminEmails: ReadonlySet<string>,
): Promise<string[]> {
  const set = await readAlertEmailSetting(db);
  return set.length > 0 ? set : [...adminEmails].sort();
}

// An on-or-off setting, as a boolean.
export async function readOnOffSetting(
  db: DatabaseClient,
  key: "KIOSK_SHOW_JOB_TITLES",
): Promise<boolean> {
  return (await readSetting(db, key)) === "true";
}

// The state-to-time-zone map, for the sync. A state is looked up in
// capitals, as the map stores it.
export async function readStateTimeZones(
  db: Database,
): Promise<ReadonlyMap<string, string>> {
  const json = await readSetting(db, "STATE_TIME_ZONES");
  return new Map(Object.entries(JSON.parse(json) as Record<string, string>));
}
