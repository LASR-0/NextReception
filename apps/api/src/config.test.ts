import { describe, expect, test, vi } from "vitest";
import { ConfigError, loadConfig, loadConfigOrExit } from "./config.js";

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
  test("uses the defaults when nothing is set", () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      bodyLimitBytes: 102_400,
      logLevel: "info",
    });
  });

  test("reads every setting", () => {
    expect(
      loadConfig({ PORT: "8080", BODY_LIMIT_BYTES: "2048", LOG_LEVEL: "warn" }),
    ).toEqual({ port: 8080, bodyLimitBytes: 2048, logLevel: "warn" });
  });

  test("treats an empty value as unset", () => {
    expect(loadConfig({ PORT: "", LOG_LEVEL: "" })).toMatchObject({
      port: 3000,
      logLevel: "info",
    });
  });

  test("ignores variables it doesn't know", () => {
    expect(loadConfig({ HOME: "/home/someone" }).port).toBe(3000);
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
  ])("rejects %s=%s, naming the setting", (name, value, message) => {
    expect(problemsFor({ [name]: value })).toEqual([message]);
  });

  test("lists every problem at once", () => {
    expect(problemsFor({ PORT: "abc", LOG_LEVEL: "loud" })).toHaveLength(2);
  });

  test("never repeats the value it rejected", () => {
    const value = "not-a-port-but-maybe-a-secret";
    expect(problemsFor({ PORT: value }).join("\n")).not.toContain(value);
  });
});

describe("loadConfigOrExit", () => {
  test("writes the problems and exits with status 1", () => {
    const writeError = vi.fn<(text: string) => void>();
    const exit = vi.fn<(code: number) => never>(() => {
      throw new Error("exited");
    });

    expect(() =>
      loadConfigOrExit({ PORT: "abc" }, { writeError, exit }),
    ).toThrow("exited");
    expect(writeError).toHaveBeenCalledWith(
      "Configuration error:\n  PORT must be a whole number\n",
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  test("returns the config when it is valid", () => {
    const exit = vi.fn<(code: number) => never>();
    expect(loadConfigOrExit({}, { writeError: vi.fn(), exit }).port).toBe(3000);
    expect(exit).not.toHaveBeenCalled();
  });
});
