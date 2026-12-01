import { z } from "zod";

// The API's settings, read from the environment once at startup and checked
// with zod. A missing or malformed value stops the process with a message
// naming the setting, never a half-working server.
//
// Settings join as the work packages that use them land: the identity header
// and admin list in C, the database path in D, HRT in E.
//
// Error messages name the setting and the rule, never the value, because
// later settings hold secrets.

// An empty variable (`PORT=`) counts as unset, so it gets the default or the
// "required" message rather than a confusing parse error.
const unsetIfEmpty = (value: unknown) => (value === "" ? undefined : value);

// The default sits inside the preprocess step so it also covers an empty
// value, which the preprocess turns into undefined.
const wholeNumber = (
  name: string,
  { min, max, fallback }: { min: number; max: number; fallback: number },
) =>
  z.preprocess(
    unsetIfEmpty,
    z.coerce
      .number({ error: `${name} must be a whole number` })
      .int(`${name} must be a whole number`)
      .min(min, `${name} must be at least ${String(min)}`)
      .max(max, `${name} must be at most ${String(max)}`)
      .default(fallback),
  );

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

const Environment = z.object({
  // The port Node listens on inside the container. Caddy reaches it over the
  // Docker network; it is never published on the host.
  PORT: wholeNumber("PORT", { min: 1, max: 65_535, fallback: 3000 }),

  // The largest request body any route accepts by default, in bytes. A whole
  // number, not a string like "100kb": Express once ignored an invalid limit
  // string and stopped checking sizes (CVE-2026-12590). Routes that take
  // larger bodies (photos, later) mount their own parser.
  BODY_LIMIT_BYTES: wholeNumber("BODY_LIMIT_BYTES", {
    min: 1,
    max: 1_048_576,
    fallback: 102_400,
  }),

  LOG_LEVEL: z.preprocess(
    unsetIfEmpty,
    z
      .enum(LOG_LEVELS, {
        error: `LOG_LEVEL must be one of: ${LOG_LEVELS.join(", ")}`,
      })
      .default("info"),
  ),
});

export interface Config {
  port: number;
  bodyLimitBytes: number;
  logLevel: (typeof LOG_LEVELS)[number];
}

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Configuration error:\n${problems.map((p) => `  ${p}`).join("\n")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

// Parses the environment, listing every problem at once so a bad deploy is
// fixed in one go rather than one restart per setting. A setting with no
// default that is unset or empty is reported as required.
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = Environment.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => {
        const name = String(issue.path[0]);
        return unsetIfEmpty(env[name]) === undefined
          ? `${name} is required`
          : issue.message;
      }),
    );
  }
  const { PORT, BODY_LIMIT_BYTES, LOG_LEVEL } = result.data;
  return { port: PORT, bodyLimitBytes: BODY_LIMIT_BYTES, logLevel: LOG_LEVEL };
}

// For the entry point: load the config, or write the problems to stderr and
// exit with status 1 before anything else starts.
export function loadConfigOrExit(
  env: NodeJS.ProcessEnv,
  io: {
    writeError: (text: string) => void;
    exit: (code: number) => never;
  } = {
    writeError: (text) => process.stderr.write(text),
    exit: (code) => process.exit(code),
  },
): Config {
  try {
    return loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      io.writeError(`${error.message}\n`);
      return io.exit(1);
    }
    throw error;
  }
}
