import { describe, expect, test } from "vitest";
import {
  type LogFields,
  type LogLevel,
  createLogger,
  errorFields,
  runWithRequestId,
} from "./logger.js";

function capture(level: LogLevel = "debug") {
  const lines: string[] = [];
  const logger = createLogger({ level, write: (line) => lines.push(line) });
  const entries = () =>
    lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, lines, entries };
}

describe("the logger", () => {
  test("writes one JSON object per line with time, level and message", () => {
    const { logger, lines, entries } = capture();
    logger.info("Started", { port: 3000 });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.endsWith("\n")).toBe(true);
    expect(entries()[0]).toEqual({
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as unknown,
      level: "info",
      msg: "Started",
      port: 3000,
    });
  });

  test("leaves out lines below the configured level", () => {
    const { logger, entries } = capture("warn");
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    expect(entries().map((e) => e.level)).toEqual(["warn", "error"]);
  });

  test("adds the request id inside a request, and only there", async () => {
    const { logger, entries } = capture();
    logger.info("before");
    await runWithRequestId("req-1", async () => {
      await Promise.resolve();
      logger.info("inside, after an await");
    });
    logger.info("after");
    expect(entries().map((e) => e.requestId)).toEqual([
      undefined,
      "req-1",
      undefined,
    ]);
  });

  test.each([
    "authorization",
    "Authorisation",
    "cookie",
    "password",
    "clientSecret",
    "token",
    "apiKey",
    "hrt_api_key",
    "mobile",
    "phoneNumber",
  ])("replaces the value of a field named %s", (name) => {
    const { logger, lines } = capture();
    logger.info("x", { [name]: "do-not-log-me" });
    expect(lines[0]).not.toContain("do-not-log-me");
    expect(lines[0]).toContain(`"${name}":"[removed]"`);
  });

  test("won't log an object, even if the types are cast away", () => {
    const { logger, lines } = capture();
    const body = { visitorName: "Sam Example" };
    logger.info("x", { body } as unknown as LogFields);
    expect(lines[0]).not.toContain("Sam Example");
    expect(lines[0]).toContain('"body":"[not logged: object]"');
  });

  test("won't let a field overwrite the line's own", () => {
    const { logger, entries } = capture();
    runWithRequestId("real", () => {
      logger.info("real message", {
        level: "forged",
        msg: "forged",
        requestId: "forged",
        time: "forged",
      });
    });
    expect(entries()[0]).toMatchObject({
      level: "info",
      msg: "real message",
      requestId: "real",
    });
    expect(entries()[0]?.time).not.toBe("forged");
  });
});

describe("errorFields", () => {
  test("keeps an error's name, message and stack", () => {
    const fields = errorFields(new TypeError("bad thing"));
    expect(fields).toMatchObject({
      errorName: "TypeError",
      errorMessage: "bad thing",
    });
    expect(fields.stack).toContain("bad thing");
  });

  test("copes with something that isn't an Error", () => {
    expect(errorFields("just a string")).toEqual({
      errorMessage: "just a string",
    });
    expect(errorFields({ some: "object" })).toEqual({
      errorMessage: "non-Error value thrown",
    });
  });
});
