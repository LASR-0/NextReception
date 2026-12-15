import { describe, expect, test, vi } from "vitest";
import {
  ConfigError,
  exitIfConfigError,
  loadConfig,
  loadConfigOrExit,
  orExitOnConfigError,
} from "./config.js";

// The required settings, so each test only states what it's about.
const REQUIRED = {
  DATABASE_FILE: "/data/nextreception.db",
  AUTH_EMAIL_HEADER: "X-User-Email",
  ADMIN_EMAILS: "admin@example.org",
  PUBLIC_ORIGIN: "https://reception.example.org",
  PROXY_SECRET: "0123456789abcdef0123456789abcdef",
  ORGANISATION_NAME: "Example Org",
  HRT_URL: "http://127.0.0.1:5844",
  HRT_API_KEY: "hrt_test_0123456789abcdef0123456789abcdef",
  FILES_DIR: "/files",
};

function problemsFor(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error("expected loadConfig to fail");
}

describe("loadConfig", () => {
  test("uses the defaults for everything optional", () => {
    expect(loadConfig(REQUIRED)).toEqual({
      port: 3000,
      bodyLimitBytes: 102_400,
      logLevel: "info",
      databaseFile: "/data/nextreception.db",
      authEmailHeader: "x-user-email",
      authNameHeader: null,
      adminEmails: new Set(["admin@example.org"]),
      wardenEmails: new Set(),
      superUserEmails: new Set(),
      publicOrigin: "https://reception.example.org",
      proxySecret: "0123456789abcdef0123456789abcdef",
      organisationName: "Example Org",
      organisationLogoFile: null,
      organisationThemeFile: null,
      signOutUrl: null,
      signOutCookies: null,
      dashboardDir: null,
      filesDir: "/files",
      hrtUrl: "http://127.0.0.1:5844",
      hrtApiKey: "hrt_test_0123456789abcdef0123456789abcdef",
      backup: null,
      mail: null,
    });
  });

  test("reads every setting", () => {
    expect(
      loadConfig({
        PORT: "8080",
        BODY_LIMIT_BYTES: "2048",
        LOG_LEVEL: "warn",
        DATABASE_FILE: "/srv/reception/data.db",
        AUTH_EMAIL_HEADER: "Remote-Email",
        AUTH_NAME_HEADER: "Remote-Name",
        ADMIN_EMAILS: "a@example.org,b@example.org",
        WARDEN_EMAILS: "Warden@Example.org",
        SUPER_USER_EMAILS: "desk@example.org, lead@example.org",
        PUBLIC_ORIGIN: "https://visitors.example.org",
        PROXY_SECRET: "fedcba9876543210fedcba9876543210",
        ORGANISATION_NAME: "  Example Health  ",
        ORGANISATION_LOGO_FILE: "/branding/logo.svg",
        ORGANISATION_THEME_FILE: "/branding/theme.json",
        SIGN_OUT_URL: "https://auth.example.org/logout?rd=reception",
        SIGN_OUT_COOKIES: "session",
        SIGN_OUT_COOKIE_DOMAIN: "example.org",
        DASHBOARD_DIR: "/app/dashboard",
        HRT_URL: "https://hrt.example.org/",
        HRT_API_KEY: "another_key_fedcba9876543210fedcba9876543210",
        FILES_DIR: "/srv/reception/files",
        BACKUP_DIR: "/backups",
        BACKUP_HOUR: "23",
        BACKUP_TIME_ZONE: "australia/perth",
        NODE_ENV: "production",
        SMTP_HOST: "relay.example.org",
        SMTP_PORT: "25",
        SMTP_USER: "service-account",
        SMTP_PASS: "not a real password",
        MAIL_FROM: "reception@example.org",
        MAIL_FROM_NAME: "Example Reception",
      }),
    ).toEqual({
      port: 8080,
      bodyLimitBytes: 2048,
      logLevel: "warn",
      databaseFile: "/srv/reception/data.db",
      authEmailHeader: "remote-email",
      authNameHeader: "remote-name",
      adminEmails: new Set(["a@example.org", "b@example.org"]),
      wardenEmails: new Set(["warden@example.org"]),
      superUserEmails: new Set(["desk@example.org", "lead@example.org"]),
      publicOrigin: "https://visitors.example.org",
      proxySecret: "fedcba9876543210fedcba9876543210",
      organisationName: "Example Health",
      organisationLogoFile: "/branding/logo.svg",
      organisationThemeFile: "/branding/theme.json",
      signOutUrl: "https://auth.example.org/logout?rd=reception",
      signOutCookies: { names: ["session"], domain: "example.org" },
      dashboardDir: "/app/dashboard",
      filesDir: "/srv/reception/files",
      hrtUrl: "https://hrt.example.org",
      hrtApiKey: "another_key_fedcba9876543210fedcba9876543210",
      backup: { dir: "/backups", hour: 23, timeZone: "Australia/Perth" },
      mail: {
        host: "relay.example.org",
        port: 25,
        auth: { user: "service-account", pass: "not a real password" },
        from: { name: "Example Reception", address: "reception@example.org" },
        redirectTo: null,
      },
    });
  });

  test("backs up after 01:00 in Brisbane unless told otherwise", () => {
    expect(loadConfig({ ...REQUIRED, BACKUP_DIR: "/backups" }).backup).toEqual({
      dir: "/backups",
      hour: 1,
      timeZone: "Australia/Brisbane",
    });
  });

  test("refuses a bad backup folder, hour or time zone", () => {
    expect(
      problemsFor({
        ...REQUIRED,
        BACKUP_DIR: "backups",
        BACKUP_HOUR: "24",
        BACKUP_TIME_ZONE: "Australia/Atlantis",
      }),
    ).toEqual([
      "BACKUP_DIR must be an absolute path",
      "BACKUP_HOUR must be at most 23",
      "BACKUP_TIME_ZONE must be a time zone like Australia/Brisbane",
    ]);
  });

  test("treats an empty value as unset", () => {
    expect(
      loadConfig({
        ...REQUIRED,
        PORT: "",
        LOG_LEVEL: "",
        AUTH_NAME_HEADER: "",
        ORGANISATION_LOGO_FILE: "",
        ORGANISATION_THEME_FILE: "",
        SIGN_OUT_URL: "",
        SIGN_OUT_COOKIES: "",
        SIGN_OUT_COOKIE_DOMAIN: "",
      }),
    ).toMatchObject({
      port: 3000,
      logLevel: "info",
      authNameHeader: null,
      organisationLogoFile: null,
      organisationThemeFile: null,
      signOutUrl: null,
      signOutCookies: null,
    });
  });

  test("takes a sign-out path on this server", () => {
    expect(
      loadConfig({ ...REQUIRED, SIGN_OUT_URL: "/oauth2/sign_out" }).signOutUrl,
    ).toBe("/oauth2/sign_out");
  });

  test("takes the sign-in's cookies for Sign out to clear, and their domain", () => {
    expect(
      loadConfig({
        ...REQUIRED,
        SIGN_OUT_COOKIES:
          " __Secure-example.session_token , __Secure-example.session_data",
        SIGN_OUT_COOKIE_DOMAIN: ".Example.org",
      }).signOutCookies,
    ).toEqual({
      names: [
        "__Secure-example.session_token",
        "__Secure-example.session_data",
      ],
      domain: "example.org",
    });
    // Its own host will do too.
    expect(
      loadConfig({
        ...REQUIRED,
        SIGN_OUT_COOKIES: "session",
        SIGN_OUT_COOKIE_DOMAIN: "reception.example.org",
      }).signOutCookies?.domain,
    ).toBe("reception.example.org");
  });

  test("refuses sign-out cookies it couldn't clear", () => {
    const cookies = { ...REQUIRED, SIGN_OUT_COOKIES: "session" };
    expect(problemsFor(cookies)).toEqual([
      "SIGN_OUT_COOKIES and SIGN_OUT_COOKIE_DOMAIN must be set together",
    ]);
    expect(
      problemsFor({ ...REQUIRED, SIGN_OUT_COOKIE_DOMAIN: "example.org" }),
    ).toEqual([
      "SIGN_OUT_COOKIES and SIGN_OUT_COOKIE_DOMAIN must be set together",
    ]);
    // A domain this server isn't in: the browser would ignore the change.
    expect(
      problemsFor({ ...cookies, SIGN_OUT_COOKIE_DOMAIN: "example.net" }),
    ).toEqual([
      "SIGN_OUT_COOKIE_DOMAIN must be PUBLIC_ORIGIN's host or a domain it's in (reception.example.org isn't in example.net)",
    ]);
    expect(
      problemsFor({ ...cookies, SIGN_OUT_COOKIE_DOMAIN: "ample.org" }),
    ).toHaveLength(1);
    // A __Secure- cookie can only be changed over https.
    expect(
      problemsFor({
        ...REQUIRED,
        PUBLIC_ORIGIN: "http://localhost:5173",
        SIGN_OUT_COOKIES: "__Secure-session",
        SIGN_OUT_COOKIE_DOMAIN: "localhost",
      }),
    ).toEqual([
      "SIGN_OUT_COOKIES has a __Secure- cookie, which only an https PUBLIC_ORIGIN can clear",
    ]);
    for (const names of ["__Host-session", "bad name", "a;b", ","]) {
      expect(
        problemsFor({
          ...REQUIRED,
          SIGN_OUT_COOKIES: names,
          SIGN_OUT_COOKIE_DOMAIN: "example.org",
        }),
      ).toEqual([
        "SIGN_OUT_COOKIES must be cookie names, comma-separated, like __Secure-session_token, none starting __Host-",
      ]);
    }
    expect(
      problemsFor({
        ...cookies,
        SIGN_OUT_COOKIE_DOMAIN: "https://example.org",
      }),
    ).toEqual(["SIGN_OUT_COOKIE_DOMAIN must be a domain like example.org"]);
  });

  test("ignores variables it doesn't know", () => {
    expect(loadConfig({ ...REQUIRED, HOME: "/home/someone" }).port).toBe(3000);
  });

  test("names every required setting that's missing", () => {
    expect(problemsFor({})).toEqual([
      "DATABASE_FILE is required",
      "AUTH_EMAIL_HEADER is required",
      "ADMIN_EMAILS is required",
      "PUBLIC_ORIGIN is required",
      "PROXY_SECRET is required",
      "ORGANISATION_NAME is required",
      "HRT_URL is required",
      "HRT_API_KEY is required",
      "FILES_DIR is required",
    ]);
  });

  test.each([
    "DATABASE_FILE",
    "AUTH_EMAIL_HEADER",
    "ADMIN_EMAILS",
    "PUBLIC_ORIGIN",
    "PROXY_SECRET",
    "ORGANISATION_NAME",
    "HRT_URL",
    "HRT_API_KEY",
    "FILES_DIR",
  ])("treats an empty %s as missing", (name) => {
    expect(problemsFor({ ...REQUIRED, [name]: "" })).toEqual([
      `${name} is required`,
    ]);
  });

  test.each([
    ["PORT", "abc", "PORT must be a whole number"],
    ["PORT", "80.5", "PORT must be a whole number"],
    ["PORT", "0", "PORT must be at least 1"],
    ["PORT", "70000", "PORT must be at most 65535"],
    ["BODY_LIMIT_BYTES", "100kb", "BODY_LIMIT_BYTES must be a whole number"],
    ["BODY_LIMIT_BYTES", "-1", "BODY_LIMIT_BYTES must be at least 1"],
    ["BODY_LIMIT_BYTES", "5000000", "BODY_LIMIT_BYTES must be at most 1048576"],
    ["LOG_LEVEL", "loud", "LOG_LEVEL must be one of: debug, info, warn, error"],
    [
      "AUTH_EMAIL_HEADER",
      "X User Email",
      "AUTH_EMAIL_HEADER must be an HTTP header name",
    ],
    [
      "AUTH_NAME_HEADER",
      "X-User:Name",
      "AUTH_NAME_HEADER must be an HTTP header name",
    ],
    ["ADMIN_EMAILS", " , ,", "ADMIN_EMAILS is required"],
    [
      "ADMIN_EMAILS",
      "a@example.org,not-an-email",
      "ADMIN_EMAILS item 2 isn't an email address",
    ],
    [
      "PUBLIC_ORIGIN",
      "reception.example.org",
      "PUBLIC_ORIGIN must be an origin like https://reception.example.org",
    ],
    [
      "PUBLIC_ORIGIN",
      "http://reception.example.org",
      "PUBLIC_ORIGIN must be an origin like https://reception.example.org",
    ],
    [
      "PUBLIC_ORIGIN",
      "https://reception.example.org/dashboard",
      "PUBLIC_ORIGIN must be an origin like https://reception.example.org",
    ],
    [
      "PROXY_SECRET",
      "x".repeat(31),
      "PROXY_SECRET must be 32 to 256 characters, with no spaces",
    ],
    [
      "PROXY_SECRET",
      "x".repeat(257),
      "PROXY_SECRET must be 32 to 256 characters, with no spaces",
    ],
    [
      "PROXY_SECRET",
      "0123456789abcdef 0123456789abcdef",
      "PROXY_SECRET must be 32 to 256 characters, with no spaces",
    ],
    [
      "DATABASE_FILE",
      "data/nextreception.db",
      "DATABASE_FILE must be an absolute path",
    ],
    [
      "HRT_URL",
      "hrt.example.org",
      "HRT_URL must be a URL like http://127.0.0.1:5844",
    ],
    [
      "HRT_URL",
      "ftp://hrt.example.org",
      "HRT_URL must be a URL like http://127.0.0.1:5844",
    ],
    [
      "HRT_URL",
      "https://user:pass@hrt.example.org",
      "HRT_URL must be a URL like http://127.0.0.1:5844",
    ],
    [
      "HRT_URL",
      "https://hrt.example.org/?a=1",
      "HRT_URL must be a URL like http://127.0.0.1:5844",
    ],
    ["DASHBOARD_DIR", "dist", "DASHBOARD_DIR must be an absolute path"],
    ["FILES_DIR", "files", "FILES_DIR must be an absolute path"],
    [
      "HRT_API_KEY",
      "short",
      "HRT_API_KEY must be 32 to 256 characters, with no spaces",
    ],
    ["ORGANISATION_NAME", "   ", "ORGANISATION_NAME is required"],
    [
      "ORGANISATION_NAME",
      "x".repeat(101),
      "ORGANISATION_NAME must be at most 100 characters",
    ],
    [
      "ORGANISATION_NAME",
      "Example\nOrg",
      "ORGANISATION_NAME can't contain control characters",
    ],
    [
      "ORGANISATION_LOGO_FILE",
      "logo.png",
      "ORGANISATION_LOGO_FILE must be an absolute path",
    ],
    [
      "ORGANISATION_THEME_FILE",
      "theme.json",
      "ORGANISATION_THEME_FILE must be an absolute path",
    ],
    [
      "SIGN_OUT_URL",
      "logout",
      "SIGN_OUT_URL must be a path like /logout or a URL like https://auth.example.org/logout",
    ],
    [
      "SIGN_OUT_URL",
      "//auth.example.org/logout",
      "SIGN_OUT_URL must be a path like /logout or a URL like https://auth.example.org/logout",
    ],
    [
      "SIGN_OUT_URL",
      "http://auth.example.org/logout",
      "SIGN_OUT_URL must be a path like /logout or a URL like https://auth.example.org/logout",
    ],
    [
      "SIGN_OUT_URL",
      "javascript:alert(1)",
      "SIGN_OUT_URL must be a path like /logout or a URL like https://auth.example.org/logout",
    ],
    [
      "SIGN_OUT_URL",
      "https://user:pw@auth.example.org/",
      "SIGN_OUT_URL must be a path like /logout or a URL like https://auth.example.org/logout",
    ],
  ])("rejects %s=%s, naming the setting", (name, value, message) => {
    expect(problemsFor({ ...REQUIRED, [name]: value })).toEqual([message]);
  });

  test("lists every problem at once", () => {
    expect(
      problemsFor({ ...REQUIRED, PORT: "abc", LOG_LEVEL: "loud" }),
    ).toHaveLength(2);
  });

  test("never repeats the value it rejected", () => {
    const value = "not-a-port-but-maybe-a-secret";
    const problems = problemsFor({
      ...REQUIRED,
      PORT: value,
      ADMIN_EMAILS: value,
      PUBLIC_ORIGIN: value,
      PROXY_SECRET: value,
      HRT_URL: value,
      HRT_API_KEY: value,
    });
    expect(problems).toHaveLength(6);
    expect(problems.join("\n")).not.toContain(value);
  });

  test.each(["WARDEN_EMAILS", "SUPER_USER_EMAILS"])(
    "refuses an %s item that isn't an email",
    (name) => {
      expect(
        problemsFor({ ...REQUIRED, [name]: "a@example.org,nobody" }),
      ).toEqual([`${name} item 2 isn't an email address`]);
    },
  );

  test("trims and lowercases admin emails, skipping empty items", () => {
    expect(
      loadConfig({
        ...REQUIRED,
        ADMIN_EMAILS: " Sam.Example@Example.org , ,alex@example.org,",
      }).adminEmails,
    ).toEqual(new Set(["sam.example@example.org", "alex@example.org"]));
  });

  test.each([
    ["http://127.0.0.1:5844", "http://127.0.0.1:5844"],
    ["https://hrt.example.org/", "https://hrt.example.org"],
    ["https://example.org/hrt/", "https://example.org/hrt"],
  ])("accepts HRT_URL=%s", (value, expected) => {
    expect(loadConfig({ ...REQUIRED, HRT_URL: value }).hrtUrl).toBe(expected);
  });

  test.each([
    ["https://reception.example.org/", "https://reception.example.org"],
    [
      "https://reception.example.org:8443",
      "https://reception.example.org:8443",
    ],
    ["http://localhost:5173", "http://localhost:5173"],
  ])("accepts PUBLIC_ORIGIN=%s", (value, expected) => {
    expect(loadConfig({ ...REQUIRED, PUBLIC_ORIGIN: value }).publicOrigin).toBe(
      expected,
    );
  });
});

describe("loadConfigOrExit", () => {
  test("writes the problems and exits with status 1", () => {
    const writeError = vi.fn<(text: string) => void>();
    const exit = vi.fn<(code: number) => never>(() => {
      throw new Error("exited");
    });

    expect(() =>
      loadConfigOrExit({ ...REQUIRED, PORT: "abc" }, { writeError, exit }),
    ).toThrow("exited");
    expect(writeError).toHaveBeenCalledWith(
      "Configuration error:\n  PORT must be a whole number\n",
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  test("returns the config when it is valid", () => {
    const exit = vi.fn<(code: number) => never>();
    expect(loadConfigOrExit(REQUIRED, { writeError: vi.fn(), exit }).port).toBe(
      3000,
    );
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("orExitOnConfigError", () => {
  test("exits on a configuration problem from any startup step", () => {
    const writeError = vi.fn<(text: string) => void>();
    const exit = vi.fn<(code: number) => never>(() => {
      throw new Error("exited");
    });
    expect(() =>
      orExitOnConfigError(
        () => {
          throw new ConfigError(["ORGANISATION_LOGO_FILE can't be read"]);
        },
        { writeError, exit },
      ),
    ).toThrow("exited");
    expect(writeError).toHaveBeenCalledWith(
      "Configuration error:\n  ORGANISATION_LOGO_FILE can't be read\n",
    );
  });

  test("lets any other error through", () => {
    const exit = vi.fn<(code: number) => never>();
    expect(() =>
      orExitOnConfigError(
        () => {
          throw new TypeError("a bug");
        },
        { writeError: vi.fn(), exit },
      ),
    ).toThrow("a bug");
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("exitIfConfigError", () => {
  test("rethrows anything that isn't a configuration problem", () => {
    const exit = vi.fn<(code: number) => never>();
    expect(() =>
      exitIfConfigError(new TypeError("a bug"), { writeError: vi.fn(), exit }),
    ).toThrow("a bug");
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("email settings (brief 4)", () => {
  const RELAY = {
    ...REQUIRED,
    SMTP_HOST: "smtp.example.org",
    MAIL_FROM: " Reception@Example.org ",
    MAIL_REDIRECT_TO: "Developer@example.org",
  };

  test("are optional in development, where nothing is sent", () => {
    expect(loadConfig(REQUIRED).mail).toBeNull();
  });

  test("give the relay, the sender and the redirect", () => {
    expect(loadConfig(RELAY).mail).toEqual({
      host: "smtp.example.org",
      port: 587,
      auth: null,
      from: { name: "Example Org", address: "reception@example.org" },
      redirectTo: "developer@example.org",
    });
  });

  test("read the port, the login and the sender's name", () => {
    expect(
      loadConfig({
        ...RELAY,
        SMTP_PORT: "2525",
        SMTP_USER: "service-account",
        SMTP_PASS: "not a real password",
        MAIL_FROM_NAME: "Example Reception",
      }).mail,
    ).toMatchObject({
      port: 2525,
      auth: { user: "service-account", pass: "not a real password" },
      from: { name: "Example Reception" },
    });
  });

  test("need a relay in production, and no redirect there", () => {
    expect(problemsFor({ ...REQUIRED, NODE_ENV: "production" })).toEqual([
      "SMTP_HOST is required in production",
    ]);
    const production = { ...RELAY, MAIL_REDIRECT_TO: "" };
    expect(
      loadConfig({ ...production, NODE_ENV: "production" }).mail?.redirectTo,
    ).toBeNull();
  });

  test("refuse to send outside production without the redirect (D93)", () => {
    const unredirected = { ...RELAY, MAIL_REDIRECT_TO: "" };
    expect(problemsFor(unredirected)).toEqual([
      "MAIL_REDIRECT_TO is required outside production when SMTP_HOST is set, so development never emails real staff",
    ]);
    expect(problemsFor({ ...unredirected, NODE_ENV: "test" })).toHaveLength(1);
  });

  test("need a sender with the relay, and the login whole", () => {
    expect(problemsFor({ ...RELAY, MAIL_FROM: "" })).toEqual([
      "MAIL_FROM is required when SMTP_HOST is set",
    ]);
    expect(problemsFor({ ...RELAY, SMTP_USER: "service-account" })).toEqual([
      "SMTP_USER and SMTP_PASS must be set together",
    ]);
  });

  test("refuse a malformed host, port or address, never echoing the password", () => {
    const problems = problemsFor({
      ...RELAY,
      SMTP_HOST: "smtp://relay",
      SMTP_PORT: "0",
      MAIL_FROM: "reception",
      MAIL_REDIRECT_TO: "me at example",
      SMTP_USER: "service-account",
      SMTP_PASS: "x".repeat(300),
    });
    expect(problems).toEqual([
      "SMTP_HOST must be a host name or IP address",
      "SMTP_PORT must be at least 1",
      "SMTP_PASS must be at most 256 characters",
      "MAIL_FROM must be an email address",
      "MAIL_REDIRECT_TO must be an email address",
    ]);
    expect(problems.join(" ")).not.toContain("xxxx");
  });
});
