import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "./app.js";
import type { Config } from "./config.js";
import { ConfigError } from "./config.js";
import { DASHBOARD_CSP, checkDashboardDir } from "./dashboard.js";
import { createLogger } from "./logger.js";
import { PROXY_SECRET_HEADER } from "./proxy-secret.js";

// A built dashboard in a temporary folder, with a file beside it that must
// never be served.
const root = mkdtempSync(join(tmpdir(), "nextreception-dashboard-"));
const dist = join(root, "dist");
mkdirSync(join(dist, "assets"), { recursive: true });
writeFileSync(
  join(dist, "index.html"),
  "<!doctype html><title>Reception</title>",
);
writeFileSync(join(dist, "assets", "index-abc123.js"), "console.log(1);");
writeFileSync(join(root, "secret.txt"), "not for the web");

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
  logLevel: "error",
  databaseFile: "/unused.db",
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
  dashboardDir: dist,
  filesDir: "/unused-files",
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};

let server: Server;
let base: string;
beforeAll(async () => {
  server = createApp(config, {
    logger: createLogger({ level: "error", write: () => undefined }),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

// Through Caddy: with its secret, signed in.
const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    headers: {
      [PROXY_SECRET_HEADER]: config.proxySecret,
      "X-User-Email": "staff@example.org",
      ...headers,
    },
  });

describe("the page", () => {
  test.each(["/", "/people", "/some/deep/address"])(
    "is index.html at %s, never cached, under the dashboard's policy",
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await response.text()).toContain("<title>Reception</title>");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-security-policy")).toBe(
        DASHBOARD_CSP,
      );
      expect(response.headers.get("x-frame-options")).toBe("DENY");
    },
  );

  test("keeps scripts to this origin: nothing inline, no eval", () => {
    const script = DASHBOARD_CSP.split("; ").find((d) =>
      d.startsWith("script-src"),
    );
    expect(script).toBe("script-src 'self'");
  });
});

describe("assets", () => {
  test("are served with their type and cached for good", async () => {
    const response = await get("/assets/index-abc123.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/javascript/);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  test("a missing one is a 404, not the page", async () => {
    const response = await get("/assets/index-gone.js");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "not_found" },
    });
  });

  test("nothing outside the dashboard's folder is reachable", async () => {
    for (const path of [
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/%2e%2e/secret.txt",
    ]) {
      const response = await get(path);
      expect(await response.text(), path).not.toContain("not for the web");
    }
  });
});

describe("the API alongside", () => {
  test("an unknown /api path is still a JSON 404 under the API's policy", async () => {
    const response = await get("/api/nothing-here");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/json/);
    expect(response.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
  });

  test("the health check is unchanged", async () => {
    expect(await (await fetch(`${base}/health`)).json()).toEqual({
      status: "ok",
    });
  });

  test("the dashboard too needs Caddy's secret", async () => {
    const response = await fetch(`${base}/`);
    expect(response.status).toBe(403);
  });
});

describe("checkDashboardDir", () => {
  test("accepts a folder with index.html", () => {
    expect(() => {
      checkDashboardDir(dist);
    }).not.toThrow();
  });

  test("refuses one without it", () => {
    expect(() => {
      checkDashboardDir(root);
    }).toThrow(ConfigError);
  });
});
