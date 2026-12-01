import { z } from "zod";
import { LOG_LEVELS, type LogLevel } from "./logger.js";

// The API's settings, read from the environment once at startup and checked
// with zod. A missing or malformed value stops the process with a message
// naming the setting, never a half-working server.
//
// Settings join as the work packages that use them land: the database path
// in D, HRT in E.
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

// An HTTP header name (RFC 9110 token characters), lowercased because that's
// how Node presents incoming headers.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const headerName = (name: string) =>
  z
    .string()
    .regex(HEADER_NAME, `${name} must be an HTTP header name`)
    .transform((value) => value.toLowerCase());

// Comma-separated emails, trimmed and lowercased. Empty items (a trailing
// comma) are skipped; there must be at least one.
const emailList = (name: string) =>
  z.string().transform((value, ctx) => {
    const items = value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item !== "");
    if (items.length === 0) {
      ctx.addIssue({ code: "custom", message: `${name} is required` });
      return z.NEVER;
    }
    items.forEach((item, index) => {
      if (!z.email().safeParse(item).success) {
        ctx.addIssue({
          code: "custom",
          message: `${name} item ${String(index + 1)} isn't an email address`,
        });
      }
    });
    return new Set(items);
  });

// The origin the dashboard is served from, as a browser writes it in the
// Origin header: https, no path. Plain http only for local development.
const origin = (name: string) =>
  z.string().transform((value, ctx) => {
    const problem = `${name} must be an origin like https://reception.example.org`;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const schemeOk =
      url.protocol === "https:" || (url.protocol === "http:" && local);
    const bare =
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      url.username === "" &&
      url.password === "";
    if (!schemeOk || !bare) {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    return url.origin;
  });

const Environment = z.object({
  // The port Node listens on inside the container. Only Caddy may reach it;
  // how, with Caddy running on the host, is settled in work package C8.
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

  // The headers the forward-auth proxy sets after checking the person's
  // session: their email (required) and display name (optional). The proxy
  // must strip any copy a client sends.
  AUTH_EMAIL_HEADER: z.preprocess(
    unsetIfEmpty,
    headerName("AUTH_EMAIL_HEADER"),
  ),
  AUTH_NAME_HEADER: z.preprocess(
    unsetIfEmpty,
    headerName("AUTH_NAME_HEADER").optional(),
  ),

  // Staff who may change settings, by email. Bootstraps admin access; a
  // later brief moves the list into the dashboard.
  ADMIN_EMAILS: z.preprocess(unsetIfEmpty, emailList("ADMIN_EMAILS")),

  // The dashboard's own origin, which the CSRF check compares a request's
  // Origin header against.
  PUBLIC_ORIGIN: z.preprocess(unsetIfEmpty, origin("PUBLIC_ORIGIN")),
});

export interface Config {
  port: number;
  bodyLimitBytes: number;
  logLevel: LogLevel;
  authEmailHeader: string;
  authNameHeader: string | null;
  adminEmails: ReadonlySet<string>;
  publicOrigin: string;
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
  const data = result.data;
  return {
    port: data.PORT,
    bodyLimitBytes: data.BODY_LIMIT_BYTES,
    logLevel: data.LOG_LEVEL,
    authEmailHeader: data.AUTH_EMAIL_HEADER,
    authNameHeader: data.AUTH_NAME_HEADER ?? null,
    adminEmails: data.ADMIN_EMAILS,
    publicOrigin: data.PUBLIC_ORIGIN,
  };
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
