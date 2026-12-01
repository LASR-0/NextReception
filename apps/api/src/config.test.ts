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
      publicOrigin: "https://reception.example.org",
      proxySecret: "0123456789abcdef0123456789abcdef",
      organisationName: "Example Org",
      organisationLogoFile: null,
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
        PUBLIC_ORIGIN: "https://visitors.example.org",
        PROXY_SECRET: "fedcba9876543210fedcba9876543210",
        ORGANISATION_NAME: "  Example Health  ",
        ORGANISATION_LOGO_FILE: "/data/branding/logo.svg",
      }),
    ).toEqual({
      port: 8080,
      bodyLimitBytes: 2048,
      logLevel: "warn",
      databaseFile: "/srv/reception/data.db",
      authEmailHeader: "remote-email",
      authNameHeader: "remote-name",
      adminEmails: new Set(["a@example.org", "b@example.org"]),
      publicOrigin: "https://visitors.example.org",
      proxySecret: "fedcba9876543210fedcba9876543210",
      organisationName: "Example Health",
      organisationLogoFile: "/data/branding/logo.svg",
    });
  });

  test("treats an empty value as unset", () => {
    expect(
      loadConfig({
        ...REQUIRED,
        PORT: "",
        LOG_LEVEL: "",
        AUTH_NAME_HEADER: "",
        ORGANISATION_LOGO_FILE: "",
      }),
    ).toMatchObject({
      port: 3000,
      logLevel: "info",
      authNameHeader: null,
      organisationLogoFile: null,
    });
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
    ]);
  });

  test.each([
    "DATABASE_FILE",
    "AUTH_EMAIL_HEADER",
    "ADMIN_EMAILS",
    "PUBLIC_ORIGIN",
    "PROXY_SECRET",
    "ORGANISATION_NAME",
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
    });
    expect(problems).toHaveLength(4);
    expect(problems.join("\n")).not.toContain(value);
  });

  test("trims and lowercases admin emails, skipping empty items", () => {
    expect(
      loadConfig({
        ...REQUIRED,
        ADMIN_EMAILS: " Sam.Example@Example.org , ,alex@example.org,",
      }).adminEmails,
    ).toEqual(new Set(["sam.example@example.org", "alex@example.org"]));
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
