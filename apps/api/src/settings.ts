import { z } from "zod";
import { ConfigError } from "./config.js";
import type { Database } from "./db.js";
import type { Logger } from "./logger.js";

// Settings an admin can change while the API runs (in the dashboard, later),
// stored in the Setting table. Deployment settings that need a restart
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

// The IANA time zone Node knows by this name, spelt as Node spells it, or
// null for one it doesn't know.
function timeZoneNamed(name: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-AU", {
      timeZone: name,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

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
      "Each HRT state's time zone. The HRT sync gives every location the zone for its state, and fails if a location's state isn't listed.",
    schema: stateTimeZones("STATE_TIME_ZONES"),
    defaultValue: AUSTRALIAN_STATE_TIME_ZONES,
  },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTINGS;

const KEYS = Object.keys(SETTINGS) as SettingKey[];

// An empty variable counts as unset, as in config.ts.
const fromEnvironment = (env: NodeJS.ProcessEnv, key: SettingKey) => {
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
  db: Database,
  key: SettingKey,
): Promise<string> {
  const row = await db.setting.findUnique({ where: { key } });
  if (row === null) throw new Error(`Setting ${key} has no value`);
  const checked = check(key, row.value);
  if (!checked.ok) throw new Error(checked.problem);
  return checked.value;
}

// The state-to-time-zone map, for the sync. A state is looked up in
// capitals, as the map stores it.
export async function readStateTimeZones(
  db: Database,
): Promise<ReadonlyMap<string, string>> {
  const json = await readSetting(db, "STATE_TIME_ZONES");
  return new Map(Object.entries(JSON.parse(json) as Record<string, string>));
}
