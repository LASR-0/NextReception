import { isAbsolute } from "node:path";
import { z } from "zod";
import { LOG_LEVELS, type LogLevel } from "./logger.js";
import { timeZoneNamed } from "./time-zone.js";

// The API's settings, read from the environment once at startup and checked
// with zod. A missing or malformed value stops the process with a message
// naming the setting, never a half-working server.
//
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

// Text shown to people, such as the organisation's name: trimmed, not
// blank, of a sensible length, with no control characters.
const CONTROL_CHARACTER = /\p{Cc}/u;
const displayText = (name: string, max: number) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, `${name} is required`)
        .max(max, `${name} must be at most ${String(max)} characters`)
        .refine(
          (value) => !CONTROL_CHARACTER.test(value),
          `${name} can't contain control characters`,
        ),
    );

// A shared secret sent in a header: visible ASCII only (no spaces), long
// enough not to be guessed.
const SECRET = /^[\x21-\x7e]{32,256}$/;
const secret = (name: string) =>
  z
    .string()
    .regex(SECRET, `${name} must be 32 to 256 characters, with no spaces`);

// A service's base URL: http or https (HRT is reached on the server's own
// network, so plain http is allowed), no credentials, query or fragment. A
// trailing slash is dropped, so paths can be added with "/api/...".
const serviceUrl = (name: string) =>
  z.string().transform((value, ctx) => {
    const problem = `${name} must be a URL like http://127.0.0.1:5844`;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    const ok =
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "";
    if (!ok) {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  });

// The forward-auth service's session cookies, which Sign out clears: their
// names, comma-separated, each a cookie name as RFC 6265 allows. A
// __Host- cookie can't be set for a domain, so it can't be cleared from
// here.
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const cookieNames = (name: string) =>
  z.string().transform((value, ctx) => {
    const names = value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const bad = names.find(
      (part) => !COOKIE_NAME.test(part) || part.startsWith("__Host-"),
    );
    if (names.length === 0 || bad !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: `${name} must be cookie names, comma-separated, like __Secure-session_token, none starting __Host-`,
      });
      return z.NEVER;
    }
    return names;
  });

// The domain those cookies are set for, as the browser lists it, without
// a leading dot.
const cookieDomain = (name: string) =>
  z.string().transform((value, ctx) => {
    const domain = value.trim().replace(/^\./, "").toLowerCase();
    if (
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(
        domain,
      )
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${name} must be a domain like example.org`,
      });
      return z.NEVER;
    }
    return domain;
  });

// Where the dashboard's Sign out button goes: the forward-auth service's
// sign-out address, on this server (a path) or its own (https; plain http
// only for local development). No credentials.
const signOutUrl = (name: string) =>
  z.string().transform((value, ctx) => {
    const problem = `${name} must be a path like /logout or a URL like https://auth.example.org/logout`;
    if (value.startsWith("/") && !value.startsWith("//")) {
      if (/[\s\\]/.test(value)) {
        ctx.addIssue({ code: "custom", message: problem });
        return z.NEVER;
      }
      return value;
    }
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const ok =
      (url.protocol === "https:" || (url.protocol === "http:" && local)) &&
      url.username === "" &&
      url.password === "";
    if (!ok) {
      ctx.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    return url.href;
  });

// A mail server's host name or IPv4 address: letters, digits, dots and
// hyphens.
const HOST = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const host = (name: string) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().regex(HOST, `${name} must be a host name or IP address`));

// One email address, trimmed and lowercased.
const emailAddress = (name: string) =>
  z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .pipe(z.email(`${name} must be an email address`));

const absolutePath = (name: string) =>
  z.string().refine(isAbsolute, `${name} must be an absolute path`);

// An IANA time zone, spelt as Node spells it.
const timeZone = (name: string) =>
  z.string().transform((value, ctx) => {
    const zone = timeZoneNamed(value.trim());
    if (zone === null) {
      ctx.addIssue({
        code: "custom",
        message: `${name} must be a time zone like Australia/Brisbane`,
      });
      return z.NEVER;
    }
    return zone;
  });

const Environment = z.object({
  // The port Node listens on inside the container. Only Caddy may reach it;
  // how, with Caddy running on the host, is settled in work package C8.
  PORT: wholeNumber("PORT", { min: 1, max: 65_535, fallback: 3000 }),

  // The largest request body any route accepts by default, in bytes. A whole
  // number, not a string like "100kb": Express once ignored an invalid limit
  // string and stopped checking sizes (CVE-2026-12590). A route that takes
  // a larger body (the kiosk's sign-in, with its photo) reads its own.
  BODY_LIMIT_BYTES: wholeNumber("BODY_LIMIT_BYTES", {
    min: 1,
    max: 1_048_576,
    fallback: 102_400,
  }),

  // The SQLite database file, on the data volume in a container. Its folder
  // must exist and be writable (WAL keeps two files beside it). The Prisma
  // CLI reads the same setting (prisma.config.ts).
  DATABASE_FILE: z.preprocess(unsetIfEmpty, absolutePath("DATABASE_FILE")),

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

  // Optional: fire wardens and super users, by email (D69). Each sees and
  // acts on every visit at their own HRT location's site; super users are
  // like admins without configuration or settings. Admins can do all of it.
  WARDEN_EMAILS: z.preprocess(
    unsetIfEmpty,
    emailList("WARDEN_EMAILS").optional(),
  ),
  SUPER_USER_EMAILS: z.preprocess(
    unsetIfEmpty,
    emailList("SUPER_USER_EMAILS").optional(),
  ),

  // The dashboard's own origin, which the CSRF check compares a request's
  // Origin header against.
  PUBLIC_ORIGIN: z.preprocess(unsetIfEmpty, origin("PUBLIC_ORIGIN")),

  // The secret Caddy sends with every request it passes on (decision D24);
  // any request without it is refused. The same value goes in Caddy's
  // environment file. Make one with `openssl rand -hex 32`.
  PROXY_SECRET: z.preprocess(unsetIfEmpty, secret("PROXY_SECRET")),

  // The organisation's name: the logo's text alternative, and shown in the
  // dashboard header in its place when there is no logo.
  ORGANISATION_NAME: z.preprocess(
    unsetIfEmpty,
    displayText("ORGANISATION_NAME", 100),
  ),

  // Optional: the organisation's logo, a PNG, JPEG, WebP or SVG file of at
  // most 512 KiB, read once at startup (branding.ts). In a container, a file
  // on a mounted volume. Without it, the header shows the name.
  ORGANISATION_LOGO_FILE: z.preprocess(
    unsetIfEmpty,
    absolutePath("ORGANISATION_LOGO_FILE").optional(),
  ),

  // Optional: the organisation's theme for the dashboard (D108), a JSON file
  // of at most 16 KiB giving its accent and primary button colours for light
  // and dark, read once at startup (theme.ts). Without it, Primer's colours.
  ORGANISATION_THEME_FILE: z.preprocess(
    unsetIfEmpty,
    absolutePath("ORGANISATION_THEME_FILE").optional(),
  ),

  // Optional: where the dashboard's Sign out button goes, the forward-auth
  // service's sign-out address. Without it, there's no button: signing
  // out is done there.
  SIGN_OUT_URL: z.preprocess(
    unsetIfEmpty,
    signOutUrl("SIGN_OUT_URL").optional(),
  ),

  // Optional, together: the forward-auth service's session cookies and the
  // domain they're set for, when it shares them with this server's address
  // (a parent domain). Sign out then clears them in the browser, which
  // signs it out of the service and every app behind it, before going to
  // SIGN_OUT_URL, or back to the start, where the service asks to sign in.
  // The service's own record of the session lasts until it expires.
  SIGN_OUT_COOKIES: z.preprocess(
    unsetIfEmpty,
    cookieNames("SIGN_OUT_COOKIES").optional(),
  ),
  SIGN_OUT_COOKIE_DOMAIN: z.preprocess(
    unsetIfEmpty,
    cookieDomain("SIGN_OUT_COOKIE_DOMAIN").optional(),
  ),

  // Optional: the built dashboard's folder, which the API then serves (the
  // image sets it). Unset in development, where Vite serves the dashboard.
  DASHBOARD_DIR: z.preprocess(
    unsetIfEmpty,
    absolutePath("DASHBOARD_DIR").optional(),
  ),

  // HRT, the source of people, departments and locations: its base URL, and
  // the API key the sync sends as a Bearer token. The key acts as its owner,
  // who must be an HRT admin (decision D7). It is never logged or echoed.
  HRT_URL: z.preprocess(unsetIfEmpty, serviceUrl("HRT_URL")),
  HRT_API_KEY: z.preprocess(unsetIfEmpty, secret("HRT_API_KEY")),

  // The folder for visitors' photos (photos.ts), the files volume in a
  // container (compose.yaml sets it). Required: signing in takes photos.
  FILES_DIR: z.preprocess(unsetIfEmpty, absolutePath("FILES_DIR")),

  // Optional: the folder for the daily backups (backup.ts), the backups
  // volume in a container (compose.yaml sets it). Unset, the API makes none.
  BACKUP_DIR: z.preprocess(unsetIfEmpty, absolutePath("BACKUP_DIR").optional()),

  // The daily backup runs at the first check after this hour (0 to 23) in
  // this time zone (decision D38).
  BACKUP_HOUR: wholeNumber("BACKUP_HOUR", { min: 0, max: 23, fallback: 1 }),
  BACKUP_TIME_ZONE: z.preprocess(
    unsetIfEmpty,
    timeZone("BACKUP_TIME_ZONE").default("Australia/Brisbane"),
  ),

  // "production" in the image. Anything else is development, where email
  // must be redirected (D93).
  NODE_ENV: z.preprocess(unsetIfEmpty, z.string().optional()),

  // Email (brief 4): the internal relay, reached on port 587 with STARTTLS
  // required. Its certificate isn't checked (D104). Required in production;
  // in development, unset means nothing is sent and emails stay queued.
  SMTP_HOST: z.preprocess(unsetIfEmpty, host("SMTP_HOST").optional()),
  SMTP_PORT: wholeNumber("SMTP_PORT", { min: 1, max: 65_535, fallback: 587 }),
  // The relay's login, both or neither. The password is never logged.
  SMTP_USER: z.preprocess(
    unsetIfEmpty,
    displayText("SMTP_USER", 256).optional(),
  ),
  SMTP_PASS: z.preprocess(
    unsetIfEmpty,
    z.string().max(256, "SMTP_PASS must be at most 256 characters").optional(),
  ),
  // Who emails come from (D97), e.g. a reception mailbox the relay's
  // account may send as. Required with SMTP_HOST.
  MAIL_FROM: z.preprocess(unsetIfEmpty, emailAddress("MAIL_FROM").optional()),
  // The sender's name; ORGANISATION_NAME when unset.
  MAIL_FROM_NAME: z.preprocess(
    unsetIfEmpty,
    displayText("MAIL_FROM_NAME", 100).optional(),
  ),
  // Development only (D93): every email goes to this one address instead.
  // Required outside production whenever SMTP_HOST is set, so development
  // can never email real staff.
  MAIL_REDIRECT_TO: z.preprocess(
    unsetIfEmpty,
    emailAddress("MAIL_REDIRECT_TO").optional(),
  ),
});

// Settings that depend on each other, checked once each is valid alone.
function mailProblems(data: z.infer<typeof Environment>): string[] {
  const problems: string[] = [];
  const production = data.NODE_ENV === "production";
  if (production && data.SMTP_HOST === undefined) {
    problems.push("SMTP_HOST is required in production");
  }
  if (data.SMTP_HOST !== undefined) {
    if (data.MAIL_FROM === undefined) {
      problems.push("MAIL_FROM is required when SMTP_HOST is set");
    }
    if (!production && data.MAIL_REDIRECT_TO === undefined) {
      problems.push(
        "MAIL_REDIRECT_TO is required outside production when SMTP_HOST is set, so development never emails real staff",
      );
    }
  }
  if ((data.SMTP_USER === undefined) !== (data.SMTP_PASS === undefined)) {
    problems.push("SMTP_USER and SMTP_PASS must be set together");
  }
  return problems;
}

// The sign-out cookies need their domain, one this server's address is in
// (else the browser ignores the change), and https if any is __Secure-.
function signOutCookieProblems(data: z.infer<typeof Environment>): string[] {
  const names = data.SIGN_OUT_COOKIES;
  const domain = data.SIGN_OUT_COOKIE_DOMAIN;
  if (names === undefined && domain === undefined) return [];
  if (names === undefined || domain === undefined) {
    return ["SIGN_OUT_COOKIES and SIGN_OUT_COOKIE_DOMAIN must be set together"];
  }
  const url = new URL(data.PUBLIC_ORIGIN);
  const problems: string[] = [];
  if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`)) {
    problems.push(
      `SIGN_OUT_COOKIE_DOMAIN must be PUBLIC_ORIGIN's host or a domain it's in (${url.hostname} isn't in ${domain})`,
    );
  }
  if (
    url.protocol !== "https:" &&
    names.some((name) => name.startsWith("__Secure-"))
  ) {
    problems.push(
      "SIGN_OUT_COOKIES has a __Secure- cookie, which only an https PUBLIC_ORIGIN can clear",
    );
  }
  return problems;
}

// The cookies Sign out clears, and the domain they're set for.
export interface SignOutCookies {
  names: readonly string[];
  domain: string;
}

export interface Config {
  port: number;
  bodyLimitBytes: number;
  logLevel: LogLevel;
  databaseFile: string;
  authEmailHeader: string;
  authNameHeader: string | null;
  adminEmails: ReadonlySet<string>;
  wardenEmails: ReadonlySet<string>;
  superUserEmails: ReadonlySet<string>;
  publicOrigin: string;
  proxySecret: string;
  organisationName: string;
  organisationLogoFile: string | null;
  organisationThemeFile: string | null;
  // Null when SIGN_OUT_URL is unset.
  signOutUrl: string | null;
  // Null when SIGN_OUT_COOKIES is unset.
  signOutCookies: SignOutCookies | null;
  dashboardDir: string | null;
  filesDir: string;
  hrtUrl: string;
  hrtApiKey: string;
  // Null when BACKUP_DIR is unset.
  backup: BackupConfig | null;
  // Null when SMTP_HOST is unset (development only).
  mail: MailConfig | null;
}

export interface MailConfig {
  host: string;
  port: number;
  // Null for a relay that takes mail without a login.
  auth: { user: string; pass: string } | null;
  from: { name: string; address: string };
  // Every email goes here instead, when set (D93).
  redirectTo: string | null;
}

export interface BackupConfig {
  dir: string;
  hour: number;
  timeZone: string;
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
  const problems = [...mailProblems(data), ...signOutCookieProblems(data)];
  if (problems.length > 0) throw new ConfigError(problems);
  return {
    port: data.PORT,
    bodyLimitBytes: data.BODY_LIMIT_BYTES,
    logLevel: data.LOG_LEVEL,
    databaseFile: data.DATABASE_FILE,
    authEmailHeader: data.AUTH_EMAIL_HEADER,
    authNameHeader: data.AUTH_NAME_HEADER ?? null,
    adminEmails: data.ADMIN_EMAILS,
    wardenEmails: data.WARDEN_EMAILS ?? new Set(),
    superUserEmails: data.SUPER_USER_EMAILS ?? new Set(),
    publicOrigin: data.PUBLIC_ORIGIN,
    proxySecret: data.PROXY_SECRET,
    organisationName: data.ORGANISATION_NAME,
    organisationLogoFile: data.ORGANISATION_LOGO_FILE ?? null,
    organisationThemeFile: data.ORGANISATION_THEME_FILE ?? null,
    signOutUrl: data.SIGN_OUT_URL ?? null,
    signOutCookies:
      data.SIGN_OUT_COOKIES === undefined ||
      data.SIGN_OUT_COOKIE_DOMAIN === undefined
        ? null
        : {
            names: data.SIGN_OUT_COOKIES,
            domain: data.SIGN_OUT_COOKIE_DOMAIN,
          },
    dashboardDir: data.DASHBOARD_DIR ?? null,
    filesDir: data.FILES_DIR,
    hrtUrl: data.HRT_URL,
    hrtApiKey: data.HRT_API_KEY,
    backup:
      data.BACKUP_DIR === undefined
        ? null
        : {
            dir: data.BACKUP_DIR,
            hour: data.BACKUP_HOUR,
            timeZone: data.BACKUP_TIME_ZONE,
          },
    mail:
      data.SMTP_HOST === undefined || data.MAIL_FROM === undefined
        ? null
        : {
            host: data.SMTP_HOST,
            port: data.SMTP_PORT,
            auth:
              data.SMTP_USER === undefined || data.SMTP_PASS === undefined
                ? null
                : { user: data.SMTP_USER, pass: data.SMTP_PASS },
            from: {
              name: data.MAIL_FROM_NAME ?? data.ORGANISATION_NAME,
              address: data.MAIL_FROM,
            },
            redirectTo: data.MAIL_REDIRECT_TO ?? null,
          },
  };
}

export interface ExitIo {
  writeError: (text: string) => void;
  exit: (code: number) => never;
}

const processIo: ExitIo = {
  writeError: (text) => process.stderr.write(text),
  exit: (code) => process.exit(code),
};

// For the entry point: a configuration problem is written to stderr as plain
// text, and the API exits with status 1 before anything else starts.
// Anything else is rethrown.
export function exitIfConfigError(error: unknown, io = processIo): never {
  if (error instanceof ConfigError) {
    io.writeError(`${error.message}\n`);
    return io.exit(1);
  }
  throw error;
}

// Runs a startup step that checks settings (loading the config, reading the
// logo), exiting on a configuration problem.
export function orExitOnConfigError<T>(load: () => T, io = processIo): T {
  try {
    return load();
  } catch (error) {
    return exitIfConfigError(error, io);
  }
}

export function loadConfigOrExit(
  env: NodeJS.ProcessEnv,
  io = processIo,
): Config {
  return orExitOnConfigError(() => loadConfig(env), io);
}
