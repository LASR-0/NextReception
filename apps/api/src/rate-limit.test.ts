import { ErrorResponse } from "@nextreception/contract";
import express from "express";
import { describe, expect, test } from "vitest";
import { createErrorHandler } from "./errors.js";
import { createLogger } from "./logger.js";
import {
  KIOSK_LIMITS,
  type Limit,
  RateLimiter,
  rateLimit,
} from "./rate-limit.js";

// The kiosk API's rate limits (D72). Time is a stand-in clock.

const perMinute = (limit: number, name = "test"): Limit => ({
  name,
  limit,
  windowMs: 60_000,
});

function setUp() {
  const lines: Record<string, unknown>[] = [];
  let now = 0;
  const logger = createLogger({
    level: "debug",
    write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  const limiter = new RateLimiter(logger, () => now);
  return {
    lines,
    logger,
    limiter,
    wait: (ms: number) => {
      now += ms;
    },
  };
}

describe("RateLimiter", () => {
  test("lets the limit through, then says how long until the next", () => {
    const { limiter } = setUp();
    const limit = perMinute(3);
    expect([1, 2, 3].map(() => limiter.take(limit, "device-1"))).toEqual([
      0, 0, 0,
    ]);
    // One request's worth refills in 20 seconds.
    expect(limiter.take(limit, "device-1")).toBe(20_000);
  });

  test("refills steadily, never past the limit", () => {
    const { limiter, wait } = setUp();
    const limit = perMinute(3);
    for (let i = 0; i < 3; i += 1) limiter.take(limit, "device-1");
    wait(20_000);
    expect(limiter.take(limit, "device-1")).toBe(0);
    expect(limiter.take(limit, "device-1")).toBeGreaterThan(0);

    wait(10 * 60_000);
    const after = [1, 2, 3, 4].map(() => limiter.take(limit, "device-1"));
    expect(after.slice(0, 3)).toEqual([0, 0, 0]);
    expect(after[3]).toBeGreaterThan(0);
  });

  test("keeps each key and each limit apart", () => {
    const { limiter } = setUp();
    const one = perMinute(1, "one");
    const other = perMinute(1, "other");
    expect(limiter.take(one, "device-1")).toBe(0);
    expect(limiter.take(one, "device-1")).toBeGreaterThan(0);
    expect(limiter.take(one, "device-2")).toBe(0);
    expect(limiter.take(other, "device-1")).toBe(0);
  });

  test("logs one line per burst, naming only the limit", () => {
    const { limiter, lines, wait } = setUp();
    const limit = perMinute(1, "kiosk.lookup");
    for (let i = 0; i < 5; i += 1) limiter.take(limit, "device-7");
    const warnings = () => lines.filter((l) => l.msg === "Rate limit reached");
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatchObject({
      level: "warn",
      limit: "kiosk.lookup",
    });
    expect(JSON.stringify(lines)).not.toContain("device-7");

    // Let through again, then refused again: a new burst, a new line.
    wait(60_000);
    limiter.take(limit, "device-7");
    limiter.take(limit, "device-7");
    expect(warnings()).toHaveLength(2);
  });

  test("forgets refilled keys once it holds many", () => {
    const { limiter, wait } = setUp();
    const limit = perMinute(5);
    for (let i = 0; i <= 10_000; i += 1)
      limiter.take(limit, `device-${String(i)}`);
    // None has refilled yet, so none is dropped.
    expect(limiter.size).toBe(10_001);
    wait(60_000);
    limiter.take(limit, "one-more");
    expect(limiter.size).toBe(1);
  });

  test("has D72's limits", () => {
    expect(
      Object.values(KIOSK_LIMITS).map(({ name, limit, windowMs }) => [
        name,
        limit,
        windowMs,
      ]),
    ).toEqual([
      ["kiosk", 300, 60_000],
      ["kiosk.signIn", 30, 60_000],
      ["kiosk.lookup", 10, 60_000],
      ["kiosk.search", 120, 60_000],
    ]);
  });
});

describe("rateLimit", () => {
  function appWith(
    limits: Limit[],
    keyOf: (req: express.Request) => string | null,
  ) {
    const { limiter, logger } = setUp();
    const app = express();
    app.use((_req, res, next) => {
      res.locals.requestId = "test";
      next();
    });
    app.get("/", rateLimit(limiter, limits, keyOf), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(createErrorHandler(logger));
    return app;
  }

  async function get(app: express.Express, times: number) {
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error();
    const responses: Response[] = [];
    for (let i = 0; i < times; i += 1) {
      responses.push(await fetch(`http://127.0.0.1:${String(address.port)}/`));
    }
    server.close();
    return responses;
  }

  test("answers 429 with Retry-After once any limit is reached", async () => {
    const app = appWith(
      [perMinute(5, "wide"), perMinute(2, "narrow")],
      () => "d",
    );
    const responses = await get(app, 3);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 429]);
    const refused = responses[2];
    expect(refused?.headers.get("Retry-After")).toBe("30");
    expect(ErrorResponse.parse(await refused?.json()).error).toMatchObject({
      code: "too_many_requests",
      message: "Too many requests. Wait a moment and try again.",
    });
  });

  test("lets a request with no key through", async () => {
    const app = appWith([perMinute(1)], () => null);
    const responses = await get(app, 3);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
  });
});
