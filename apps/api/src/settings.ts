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

export const SETTINGS = {
  EMAIL_DOMAIN: {
    description:
      "The domain of staff email addresses. The HRT sync gives each person firstname.lastname@ this domain, unless their email is overridden.",
    schema: domain("EMAIL_DOMAIN"),
    defaultValue: null,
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
// listed at once, as a ConfigError.
export async function seedSettings(
  db: Database,
  env: NodeJS.ProcessEnv,
  logger: Logger,
): Promise<void> {
  const stored = new Map(
    (await db.setting.findMany()).map((row) => [row.key, row.value]),
  );
  const problems: string[] = [];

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
    const updatedBy = given === undefined ? "default" : "environment";
    await db.setting.create({
      data: { key, value: checked.value, updatedBy },
    });
    logger.info("Setting filled in", { setting: key, from: updatedBy });
  }

  if (problems.length > 0) throw new ConfigError(problems);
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
