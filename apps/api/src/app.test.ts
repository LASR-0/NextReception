import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { ErrorResponse, Me, Organisation } from "@nextreception/contract";
import express from "express";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { Response as ExpressResponse } from "express";
import { createApp } from "./app.js";
import type { Config } from "./config.js";
import { requireAdmin, staffOf } from "./identity.js";
import { createLogger } from "./logger.js";
import { sendValid } from "./respond.js";
import { apiRoutes } from "./routes/index.js";
import { parseBody } from "./parse-body.js";
import { organisationRoutes } from "./routes/organisation.js";
import { signOutRoutes } from "./routes/sign-out.js";
import { PROXY_SECRET_HEADER } from "./proxy-secret.js";
import { NO_THEME_CSS, themeCss, versionOf } from "./theme.js";
import { migratedDatabase } from "./test-support/database.js";

const LIMIT = 1024;
const config: Config = {
  port: 0,
  bodyLimitBytes: LIMIT,
  logLevel: "info",
  databaseFile: "/unused/in/these/tests.db",
  authEmailHeader: "x-user-email",
  authNameHeader: "x-user-name",
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(["warden@example.org"]),
  superUserEmails: new Set(["super@example.org"]),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  organisationThemeFile: null,
  signOutUrl: null,
  signOutCookies: null,
  dashboardDir: null,
  filesDir: "/unused-files",
  hrtUrl: "http://127.0.0.1:1",
  hrtApiKey: "unused_in_these_tests_0123456789abcdef",
  backup: null,
  mail: null,
};

// A logo as branding.ts would load it: the PNG signature is enough here.
const LOGO = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const branding = {
  name: "Example Org",
  logo: { bytes: LOGO, contentType: "image/png" as const, version: "abc123" },
};

// Every line the app logs, parsed.
const logLines: Record<string, unknown>[] = [];
const logger = createLogger({
  level: "debug",
  write: (line) => logLines.push(JSON.parse(line) as Record<string, unknown>),
});

const logsFor = (requestId: string | null) =>
  logLines.filter((line) => line.requestId === requestId);

// Waits for the request's own line, logged when the response closes.
async function requestLineFor(response: Response) {
  const requestId = response.headers.get("x-request-id");
  return vi.waitFor(() => {
    const line = logsFor(requestId).find((l) => l.msg === "Request");
    if (!line) throw new Error("no request line yet");
    return line;
  });
}

// The real routes, plus test-only ones: one that echoes the parsed body,
// one that logs after the body is read, some that fail, and the
// organisation routes again for a deployment with no logo.
const api = express.Router();
// The HRT sync has its own tests (hrt/, routes/hrt-sync.test.ts); here it
// only needs to exist.
const noSync = {
  runNow: () => false,
  status: () =>
    Promise.resolve({
      running: false,
      runningSince: null,
      lastSucceededAt: null,
      lastRun: null,
    }),
};
// The site routes have their own tests (routes/sites.test.ts); here they
// only need a database.
const testDb = await migratedDatabase();
api.use(
  apiRoutes({
    filesDir: config.filesDir,
    branding,
    db: testDb.db,
    hrtSync: noSync,
  }),
);
api.use("/no-logo", organisationRoutes({ name: "Example Org", logo: null }));
// An invented theme.
const THEME_CSS = themeCss({
  light: { "fgColor-accent": "#7a3e9d" },
  dark: { "fgColor-accent": "#c08ee0" },
});
api.use(
  "/themed",
  organisationRoutes(
    { name: "Example Org", logo: null },
    {
      css: THEME_CSS,
      version: versionOf(THEME_CSS),
      colours: { light: {}, dark: {} },
    },
  ),
);
api.use(
  "/signs-out",
  organisationRoutes(
    { name: "Example Org", logo: null },
    null,
    "https://auth.example.org/logout",
  ),
);
// Sign out clearing an invented sign-in service's cookies.
const SIGN_OUT_COOKIES = {
  names: ["__Secure-example.session_token", "__Secure-example.session_data"],
  domain: "example.org",
};
api.use(
  "/clears-cookies",
  organisationRoutes({ name: "Example Org", logo: null }, null, null, true),
);
api.use("/clears-cookies", signOutRoutes(SIGN_OUT_COOKIES));
api.get("/admin-only", requireAdmin(), (_req, res) => {
  res.json({ ok: true });
});
api.post("/admin-only", requireAdmin(), (_req, res) => {
  res.json({ ok: true });
});
const someone: Me = {
  email: "sam@example.org",
  name: null,
  isAdmin: false,
  hasSiteRole: false,
  personId: null,
  siteId: null,
  sites: [],
};
api.get("/leaky-me", (_req, res) => {
  sendValid(res, Me, {
    ...someone,
    internalNote: "not in the contract",
  } as Me);
});
api.get("/broken-me", (_req, res) => {
  sendValid(res, Me, { ...someone, email: "not-an-email" });
});
api.post("/echo", (req, res) => {
  res.json({ received: req.body as unknown });
});
api.post("/checked", (req, res) => {
  const body = parseBody(
    z.strictObject({ label: z.string().min(2), minutes: z.number() }),
    req.body,
  );
  res.json({ received: body });
});
api.get("/headers", (req, res) => {
  res.json(req.headers);
});
api.get("/whoami", (_req, res) => {
  res.json(staffOf(res));
});
api.post("/log-after-body", (_req, res) => {
  logger.info("Inside the route");
  res.json({});
});
api.get("/boom", () => {
  throw new Error("database password is hunter2 at /srv/secret/path.ts:12");
});

let server: Server;
let base: string;
// How many 500s the app reported, for the repeated-errors alert.
let serverErrors = 0;

beforeAll(async () => {
  server = createApp(config, {
    logger,
    api,
    onServerError: () => {
      serverErrors += 1;
    },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  server.close();
  await testDb.close();
});

// Sends a request with these headers added, unless the test set its own.
const fetchWith =
  (defaults: Record<string, string>) =>
  (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(defaults)) {
      if (!headers.has(name)) headers.set(name, value);
    }
    return fetch(`${base}${path}`, { ...init, headers });
  };

// A request as Caddy passes it on, carrying its secret, with no one signed
// in unless the test says so.
const VIA_PROXY = { [PROXY_SECRET_HEADER]: config.proxySecret };
const viaProxy = fetchWith(VIA_PROXY);

// A signed-in staff member's request from the dashboard, through Caddy.
const send = fetchWith({
  ...VIA_PROXY,
  "X-User-Email": "staff@example.org",
  "X-User-Name": "Staff Example",
  "Sec-Fetch-Site": "same-origin",
});

const postJson = (path: string, body: RequestInit["body"], headers = {}) =>
  send(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });

// Checks the shared error shape and returns the code.
async function errorCodeOf(response: Response) {
  const body = ErrorResponse.parse(await response.json());
  expect(body.error.requestId).toBe(response.headers.get("x-request-id"));
  return body.error.code;
}

describe("health", () => {
  test("answers ok", async () => {
    const response = await send(`/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("answers 503 when the database doesn't, and logs it", async () => {
    const unhealthy = createApp(config, {
      logger,
      isHealthy: () => Promise.resolve(false),
    }).listen(0, "127.0.0.1");
    await once(unhealthy, "listening");
    try {
      const { port } = unhealthy.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${String(port)}/health`);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ status: "unavailable" });
      expect(
        logsFor(response.headers.get("x-request-id")).map((l) => l.msg),
      ).toContain("Health check failed: the database didn't answer");
    } finally {
      unhealthy.close();
    }
  });
});

describe("request ids", () => {
  test("every response gets a different one", async () => {
    const [a, b] = await Promise.all([send(`/health`), send(`/health`)]);
    expect(a.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.headers.get("x-request-id")).not.toBe(
      b.headers.get("x-request-id"),
    );
  });
});

describe("request bodies", () => {
  test("parses uncompressed JSON", async () => {
    const response = await postJson("/api/echo", JSON.stringify({ a: 1 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: { a: 1 } });
  });

  test("accepts a body exactly at the limit", async () => {
    const body = JSON.stringify({ pad: "x".repeat(LIMIT - 10) });
    expect(body.length).toBe(LIMIT);
    expect((await postJson("/api/echo", body)).status).toBe(200);
  });

  test("refuses a body one byte over the limit", async () => {
    const body = JSON.stringify({ pad: "x".repeat(LIMIT - 9) });
    const response = await postJson("/api/echo", body);
    expect(response.status).toBe(413);
    expect(await errorCodeOf(response)).toBe("payload_too_large");
  });

  test.each([
    ["gzip", gzipSync],
    ["br", brotliCompressSync],
  ])("refuses a %s-compressed body", async (encoding, compress) => {
    const response = await postJson(
      "/api/echo",
      compress(JSON.stringify({ a: 1 })),
      { "Content-Encoding": encoding },
    );
    expect(response.status).toBe(415);
    expect(await errorCodeOf(response)).toBe("unsupported_media_type");
  });

  test("refuses a compressed body that isn't labelled JSON", async () => {
    const response = await send(`/api/echo`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", "Content-Encoding": "gzip" },
      body: gzipSync("hello"),
    });
    expect(response.status).toBe(415);
  });

  test("accepts a request with an empty body and no content type", async () => {
    const response = await send("/api/echo", { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
  });

  test("refuses a body that isn't JSON", async () => {
    const response = await send(`/api/echo`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "hello",
    });
    expect(response.status).toBe(415);
    expect(await errorCodeOf(response)).toBe("unsupported_media_type");
  });

  test("refuses a body that breaks its schema, listing every problem", async () => {
    const response = await postJson(
      "/api/checked",
      JSON.stringify({ label: "V", colour: "red" }),
    );
    expect(response.status).toBe(400);
    const body = ErrorResponse.parse(await response.json());
    expect(body.error).toMatchObject({
      code: "bad_request",
      message: '"label" needs at least 2 characters. (And 2 more problems.)',
      details: [
        { path: "label", rule: "too_short" },
        { path: "minutes", rule: "required" },
        { path: "colour", rule: "unknown_field" },
      ],
    });
  });

  test("gives a route the body once it fits", async () => {
    const response = await postJson(
      "/api/checked",
      JSON.stringify({ label: "Visitor", minutes: 30 }),
    );
    expect(await response.json()).toEqual({
      received: { label: "Visitor", minutes: 30 },
    });
  });

  test("refuses a missing body where one is needed", async () => {
    const response = await send("/api/checked", { method: "POST" });
    expect(response.status).toBe(400);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({
      message: "The request needs a JSON body.",
      details: [{ path: "", rule: "required" }],
    });
  });

  test("refuses malformed JSON without echoing the parser's message", async () => {
    const response = await postJson("/api/echo", "{not json");
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(ErrorResponse.parse(JSON.parse(text)).error.code).toBe(
      "bad_request",
    );
    expect(text).not.toMatch(/Unexpected|position|SyntaxError/);
    expect(text).not.toContain("details");
  });
});

describe("errors", () => {
  test("an unknown route is a not_found error", async () => {
    const response = await send(`/api/nothing-here`);
    expect(response.status).toBe(404);
    expect(await errorCodeOf(response)).toBe("not_found");
  });

  test("a failing route gives a 500 with nothing internal in it", async () => {
    const response = await send(`/api/boom`);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(ErrorResponse.parse(JSON.parse(text)).error.code).toBe(
      "internal_error",
    );
    expect(text).not.toMatch(/hunter2|secret|\.ts|at /);
  });

  test("reports each 500, and only 500s, for the repeated-errors alert", async () => {
    const before = serverErrors;
    await send(`/api/boom`);
    await send(`/api/broken-me`);
    await send(`/api/nothing-here`);
    expect(serverErrors - before).toBe(2);
  });

  test.each(["/api/kiosk", "/api/kiosk/visits", "/api/kiosk/anything/else"])(
    "refuses %s when the app is given no kiosk routes",
    async (path) => {
      const response = await send(path);
      expect(response.status).toBe(401);
      expect(await errorCodeOf(response)).toBe("unauthenticated");
    },
  );

  test("doesn't say which framework it runs", async () => {
    const response = await send(`/health`);
    expect(response.headers.get("x-powered-by")).toBeNull();
  });
});

describe("logging", () => {
  test("logs one line per request, with its request id", async () => {
    const response = await send(`/api/nothing-here?token=abc123`);
    expect(await requestLineFor(response)).toMatchObject({
      level: "info",
      method: "GET",
      path: "/api/nothing-here",
      status: 404,
      completed: true,
      durationMs: expect.any(Number) as unknown,
    });
  });

  test("logs the client's address on kiosk routes, as Caddy forwards it", async () => {
    for (const path of ["/api/kiosk/visits", "/API/Kiosk", "/api/kiosk"]) {
      const response = await viaProxy(path, {
        headers: { "X-Forwarded-For": "203.0.113.9" },
      });
      expect(await requestLineFor(response), path).toMatchObject({
        path,
        client: "203.0.113.9",
      });
    }
  });

  test("logs no address for the dashboard's requests", async () => {
    const response = await send("/api/nothing-here", {
      headers: { "X-Forwarded-For": "203.0.113.9" },
    });
    expect(await requestLineFor(response)).not.toHaveProperty("client");
    const lookalike = await viaProxy("/api/kioskish", {
      headers: { "X-Forwarded-For": "203.0.113.9" },
    });
    expect(await requestLineFor(lookalike)).not.toHaveProperty("client");
  });

  test("never logs the query string", async () => {
    const response = await send(`/api/nothing-here?token=abc123`);
    await requestLineFor(response);
    expect(JSON.stringify(logLines)).not.toContain("abc123");
  });

  test("never logs a request body", async () => {
    const response = await postJson(
      "/api/echo",
      JSON.stringify({ visitorName: "Sam Visitor-Example" }),
    );
    await requestLineFor(response);
    expect(JSON.stringify(logLines)).not.toContain("Sam Visitor-Example");
  });

  test("logs health checks at debug, not info", async () => {
    const response = await send(`/health`);
    expect((await requestLineFor(response)).level).toBe("debug");
  });

  // The request id comes from AsyncLocalStorage. These two guard against a
  // body parser that finishes outside the request's async context: true on
  // Express 5.3.0 and Node 26 (checked 1 Dec), but not guaranteed.
  test("keeps the request id on lines logged after the body is read", async () => {
    const response = await postJson("/api/log-after-body", "{}");
    expect(response.status).toBe(200);
    const requestId = response.headers.get("x-request-id");
    expect(logsFor(requestId).map((line) => line.msg)).toContain(
      "Inside the route",
    );
  });

  test("keeps it when the body arrives in pieces", async () => {
    // A body that trickles in, so parsing finishes on later socket events.
    const chunks = ['{"a":', "1}"];
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = chunks.shift();
        if (chunk === undefined) {
          controller.close();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
        controller.enqueue(new TextEncoder().encode(chunk));
      },
    });
    const response = await send(`/api/log-after-body`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      duplex: "half",
    });
    expect(response.status).toBe(200);
    const requestId = response.headers.get("x-request-id");
    expect(logsFor(requestId).map((line) => line.msg)).toContain(
      "Inside the route",
    );
  });

  test("logs a server fault's real cause, which the client never sees", async () => {
    const response = await send(`/api/boom`);
    expect(response.status).toBe(500);
    const requestId = response.headers.get("x-request-id");
    const failure = logsFor(requestId).find((l) => l.msg === "Request failed");
    expect(failure).toMatchObject({
      level: "error",
      errorMessage: expect.stringContaining("hunter2") as unknown,
      stack: expect.stringContaining("app.test.ts") as unknown,
    });
  });

  test("doesn't log a client mistake as a server fault", async () => {
    const response = await postJson("/api/echo", "{not json");
    await requestLineFor(response);
    const requestId = response.headers.get("x-request-id");
    expect(logsFor(requestId).map((l) => l.level)).toEqual(["info"]);
  });
});

describe("security headers", () => {
  const expected = {
    "content-security-policy":
      "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
    "cross-origin-opener-policy": "same-origin",
    "cache-control": "no-store",
  };

  test.each([
    ["a 200", () => send(`/health`), 200],
    ["a 404", () => send(`/api/nothing-here`), 404],
    ["a 500", () => send(`/api/boom`), 500],
    [
      "a 413 from the body parser",
      () => postJson("/api/echo", "x".repeat(LIMIT + 1)),
      413,
    ],
    [
      "a 415",
      () =>
        postJson("/api/echo", gzipSync("{}"), { "Content-Encoding": "gzip" }),
      415,
    ],
  ])("are on %s", async (_name, send, status) => {
    const response = await send();
    expect(response.status).toBe(status);
    for (const [name, value] of Object.entries(expected)) {
      expect(response.headers.get(name), name).toBe(value);
    }
  });

  test("let no other origin read a response", async () => {
    const response = await send(`/health`, {
      headers: { Origin: "https://elsewhere.example" },
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();

    const preflight = await send(`/api/echo`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://elsewhere.example",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    expect(preflight.headers.get("access-control-allow-methods")).toBeNull();
  });
});

describe("requests that didn't come through Caddy", () => {
  test.each([
    ["no secret", {}],
    ["the wrong secret", { [PROXY_SECRET_HEADER]: "f".repeat(32) }],
    ["an empty secret", { [PROXY_SECRET_HEADER]: "" }],
    [
      "the secret with something added",
      { [PROXY_SECRET_HEADER]: `${config.proxySecret}x` },
    ],
  ])("are refused with %s, even with identity headers", async (_case, h) => {
    const response = await fetch(`${base}/api/me`, {
      headers: { "X-User-Email": "admin@example.org", ...h },
    });
    expect(response.status).toBe(403);
    expect(await errorCodeOf(response)).toBe("forbidden");
    expect(
      logsFor(response.headers.get("x-request-id")).map((line) => line.msg),
    ).toContain("Refused a request that didn't come through the proxy");
  });

  test("are refused everywhere, kiosk routes and unknown paths included", async () => {
    for (const path of ["/api/kiosk/visits", "/api/nothing-here", "/"]) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(403);
    }
  });

  test("are refused before the body is read", async () => {
    const response = await fetch(`${base}/api/echo`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
      },
      body: gzipSync(JSON.stringify({ a: 1 })),
    });
    expect(response.status).toBe(403);
  });

  test("never log the secret, or pass it to routes", async () => {
    const response = await send("/api/headers");
    const headers = (await response.json()) as Record<string, unknown>;
    expect(headers).not.toHaveProperty(PROXY_SECRET_HEADER);
    expect(JSON.stringify(logLines)).not.toContain(config.proxySecret);
  });

  test("still reach the health check, for Docker", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });
});

describe("signing in", () => {
  // Without the SIGNED_IN defaults: only the headers given.
  const asCaddySends = (headers: Record<string, string>) =>
    viaProxy(`/api/whoami`, { headers });

  test("knows the staff member from the email and name headers", async () => {
    const response = await asCaddySends({
      "X-User-Email": "  Sam.Example@Example.org ",
      "X-User-Name": "Sam Example",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      email: "sam.example@example.org",
      name: "Sam Example",
      isAdmin: false,
      hasSiteRole: false,
    });
  });

  test("marks a warden or super user, whatever the email's case (D69)", async () => {
    for (const email of ["Warden@Example.org", "SUPER@example.org"]) {
      const response = await asCaddySends({ "X-User-Email": email });
      expect(await response.json()).toMatchObject({
        isAdmin: false,
        hasSiteRole: true,
      });
    }
  });

  test("marks an admin, whatever the email's case", async () => {
    const response = await asCaddySends({
      "X-User-Email": "Admin@Example.org",
    });
    expect(await response.json()).toMatchObject({ isAdmin: true });
  });

  test("gives a null name when there's no name header", async () => {
    const response = await asCaddySends({ "X-User-Email": "sam@example.org" });
    expect(await response.json()).toMatchObject({ name: null });
  });

  test.each([
    ["no email header", {}],
    ["a blank email header", { "X-User-Email": "   " }],
    ["a value that isn't an email", { "X-User-Email": "sam" }],
    ["two emails", { "X-User-Email": "sam@example.org, admin@example.org" }],
    ["only a name", { "X-User-Name": "Sam Example" }],
  ])("refuses %s with a 401", async (_case, headers) => {
    const response = await asCaddySends(headers);
    expect(response.status).toBe(401);
    expect(await errorCodeOf(response)).toBe("unauthenticated");
  });

  test("doesn't need a sign-in for the health check", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  test("doesn't let a staff sign-in into kiosk routes", async () => {
    const response = await send("/api/kiosk/visits");
    expect(response.status).toBe(401);
    expect(ErrorResponse.parse(await response.json()).error.message).toBe(
      "Kiosk routes need a device token.",
    );
  });

  test("staffOf fails loudly on a route outside the sign-in check", () => {
    const res = { locals: {} } as unknown as ExpressResponse;
    expect(() => staffOf(res)).toThrow(/outside requireStaff/);
  });
});

describe("requests from other sites (CSRF)", () => {
  // A signed-in request with exactly these provenance headers.
  const post = (path: string, headers: Record<string, string>) =>
    viaProxy(path, {
      method: "POST",
      headers: {
        "X-User-Email": "staff@example.org",
        "Content-Type": "application/json",
        ...headers,
      },
      body: "{}",
    });

  test("accepts a change from the dashboard's own pages", async () => {
    const response = await post("/api/echo", {
      "Sec-Fetch-Site": "same-origin",
    });
    expect(response.status).toBe(200);
  });

  test.each([
    ["another site", { "Sec-Fetch-Site": "cross-site" }],
    ["a sibling subdomain", { "Sec-Fetch-Site": "same-site" }],
    ["no site at all (typed or bookmarked)", { "Sec-Fetch-Site": "none" }],
    [
      "another site, even with our Origin",
      {
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://reception.example.org",
      },
    ],
    ["an older browser on another origin", { Origin: "https://evil.example" }],
    [
      "an older browser on a sibling subdomain",
      { Origin: "https://other.example.org" },
    ],
    [
      "an older browser over plain http",
      { Origin: "http://reception.example.org" },
    ],
    ["an opaque origin", { Origin: "null" }],
    ["neither header", {}],
  ])("refuses a change from %s", async (_case, headers) => {
    const response = await post("/api/echo", headers);
    expect(response.status).toBe(403);
    const body = ErrorResponse.parse(await response.json());
    expect(body.error.code).toBe("forbidden");
    expect(body.error.message).toBe(
      "Changes can only be made from the NextReception dashboard.",
    );
  });

  test("accepts an older browser on the dashboard's own origin", async () => {
    const response = await post("/api/echo", {
      Origin: "https://reception.example.org",
    });
    expect(response.status).toBe(200);
  });

  test.each(["PUT", "PATCH", "DELETE"])(
    "checks %s as well as POST",
    async (method) => {
      const response = await viaProxy(`/api/echo`, {
        method,
        headers: {
          "X-User-Email": "staff@example.org",
          "Sec-Fetch-Site": "cross-site",
        },
      });
      expect(response.status).toBe(403);
    },
  );

  test("doesn't check reads", async () => {
    const response = await viaProxy(`/api/whoami`, {
      headers: {
        "X-User-Email": "staff@example.org",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(response.status).toBe(200);
  });

  test("leaves kiosk routes to their device tokens", async () => {
    const response = await viaProxy(`/api/kiosk/visits`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });
});

describe("GET /api/me", () => {
  const me = (headers: Record<string, string>) =>
    viaProxy(`/api/me`, { headers });

  test("says who a staff member is", async () => {
    const response = await me({
      "X-User-Email": "Sam.Example@example.org",
      "X-User-Name": "Sam Example",
    });
    expect(response.status).toBe(200);
    expect(Me.parse(await response.json())).toMatchObject({
      email: "sam.example@example.org",
      name: "Sam Example",
      isAdmin: false,
    });
  });

  test("says when they're an admin", async () => {
    const response = await me({ "X-User-Email": "admin@example.org" });
    expect(await response.json()).toMatchObject({
      email: "admin@example.org",
      name: null,
      isAdmin: true,
    });
  });

  test("refuses anyone not signed in", async () => {
    const response = await me({});
    expect(response.status).toBe(401);
    expect(await errorCodeOf(response)).toBe("unauthenticated");
  });
});

describe("GET /api/organisation", () => {
  test("gives the name and a versioned logo URL", async () => {
    const response = await send("/api/organisation");
    expect(response.status).toBe(200);
    expect(Organisation.parse(await response.json())).toEqual({
      name: "Example Org",
      logoUrl: "/api/organisation/logo?v=abc123",
      signOutUrl: null,
      signOutClearsCookies: false,
    });
  });

  test("gives a null logo URL when no logo is set", async () => {
    const response = await send("/api/no-logo/organisation");
    expect(await response.json()).toEqual({
      name: "Example Org",
      logoUrl: null,
      signOutUrl: null,
      signOutClearsCookies: false,
    });
  });

  test("gives where Sign out goes, when that's set", async () => {
    const response = await send("/api/signs-out/organisation");
    expect(await response.json()).toEqual({
      name: "Example Org",
      logoUrl: null,
      signOutUrl: "https://auth.example.org/logout",
      signOutClearsCookies: false,
    });
  });

  test("says when Sign out clears the sign-in's cookies", async () => {
    const response = await send("/api/clears-cookies/organisation");
    expect(await response.json()).toEqual({
      name: "Example Org",
      logoUrl: null,
      signOutUrl: null,
      signOutClearsCookies: true,
    });
  });

  test("refuses anyone not signed in", async () => {
    const response = await viaProxy(`/api/organisation`);
    expect(response.status).toBe(401);
  });
});

describe("POST /api/sign-out", () => {
  test("expires each of the sign-in's cookies for their domain", async () => {
    const response = await send("/api/clears-cookies/sign-out", {
      method: "POST",
    });
    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual(
      SIGN_OUT_COOKIES.names.map(
        (name) =>
          `${name}=; Domain=example.org; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`,
      ),
    );
  });

  test("refuses another site's request, so it can't sign people out", async () => {
    const response = await send("/api/clears-cookies/sign-out", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test("isn't there when no cookies are set to clear", async () => {
    const response = await send("/api/sign-out", { method: "POST" });
    expect(response.status).toBe(404);
  });
});

describe("GET /api/organisation/theme.css", () => {
  test("serves the theme as a stylesheet, checked for changes on each load", async () => {
    const response = await send("/api/themed/organisation/theme.css");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/css; charset=utf-8",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("etag")).toBe(`"${versionOf(THEME_CSS)}"`);
    expect(await response.text()).toBe(THEME_CSS);
  });

  test("answers 304 when the browser already has it", async () => {
    const etag = `"${versionOf(THEME_CSS)}"`;
    const response = await send("/api/themed/organisation/theme.css", {
      headers: { "If-None-Match": etag },
    });
    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");

    const changed = await send("/api/themed/organisation/theme.css", {
      headers: { "If-None-Match": '"an-older-theme"' },
    });
    expect(changed.status).toBe(200);
  });

  test("serves an empty stylesheet when no theme is set", async () => {
    const response = await send("/api/organisation/theme.css");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/css; charset=utf-8",
    );
    expect(await response.text()).toBe(NO_THEME_CSS);
  });

  test("refuses anyone not signed in", async () => {
    const response = await viaProxy(`/api/organisation/theme.css`);
    expect(response.status).toBe(401);
  });
});

describe("GET /api/organisation/logo", () => {
  test("serves the logo with its type, cached", async () => {
    const response = await send("/api/organisation/logo?v=abc123");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
    expect(Buffer.from(await response.arrayBuffer())).toEqual(LOGO);
  });

  test("keeps the security headers, so an SVG can't run scripts", async () => {
    const response = await send("/api/organisation/logo");
    expect(response.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("answers 404 when no logo is set", async () => {
    const response = await send("/api/no-logo/organisation/logo");
    expect(response.status).toBe(404);
    expect(await errorCodeOf(response)).toBe("not_found");
  });

  test("refuses anyone not signed in", async () => {
    const response = await viaProxy(`/api/organisation/logo`);
    expect(response.status).toBe(401);
  });
});

describe("responses through the contract", () => {
  test("drop any field the contract doesn't list", async () => {
    const response = await send("/api/leaky-me");
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("internalNote");
  });

  test("turn a body that doesn't match into a logged 500", async () => {
    const response = await send("/api/broken-me");
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("not-an-email");
    const requestId = response.headers.get("x-request-id");
    expect(logsFor(requestId).map((line) => line.msg)).toContain(
      "Request failed",
    );
  });
});

describe("admin routes", () => {
  test.each(["GET", "POST"])("let an admin through (%s)", async (method) => {
    const response = await send("/api/admin-only", {
      method,
      headers: { "X-User-Email": "Admin@Example.org" },
    });
    expect(response.status).toBe(200);
  });

  test.each(["GET", "POST"])(
    "refuse other staff with a 403 (%s)",
    async (method) => {
      const response = await send("/api/admin-only", { method });
      expect(response.status).toBe(403);
      const body = ErrorResponse.parse(await response.json());
      expect(body.error).toMatchObject({
        code: "forbidden",
        message: "Only admins can do that.",
      });
    },
  );

  test("refuse anyone not signed in with a 401 first", async () => {
    const response = await viaProxy(`/api/admin-only`);
    expect(response.status).toBe(401);
  });
});
