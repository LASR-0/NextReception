import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import express, { type RequestHandler, type Router } from "express";
import { ConfigError } from "./config.js";

// Serves the built dashboard from the same origin as the API (decision in
// the brief, section 8), so the browser sends the SSO cookie and the CSRF
// check sees a same-origin request. In development Vite serves it instead,
// and DASHBOARD_DIR is unset.
//
// Vite names every built asset after its content (index-C4nnuZz-.js), so
// assets are cached for good; index.html, which names them, never is.
// Every path outside /api and /health gets the page, so a reload on any
// address still opens the dashboard.

// The dashboard's own policy. The API's JSON keeps default-src 'none'.
// Scripts come only from this origin: nothing inline, no eval. Styles allow
// inline because Primer falls back to a <style> element, and its
// relative-time element puts one in its shadow DOM; inline styles can't run
// code. Images allow data: for the SVG icons in Primer's CSS.
export const DASHBOARD_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export function checkDashboardDir(dir: string): void {
  const index = join(dir, "index.html");
  if (!existsSync(index) || !statSync(index).isFile()) {
    throw new ConfigError([
      "DASHBOARD_DIR must be a folder holding the built dashboard (its index.html)",
    ]);
  }
}

const isApi = (path: string) =>
  path === "/api" || path.startsWith("/api/") || path === "/health";

export function dashboardRoutes(dir: string): Router {
  const router = express.Router();

  const dashboardPolicy: RequestHandler = (req, res, next) => {
    if (isApi(req.path)) {
      next("router");
      return;
    }
    res.setHeader("Content-Security-Policy", DASHBOARD_CSP);
    next();
  };
  router.use(dashboardPolicy);

  router.use(
    "/assets",
    express.static(join(dir, "assets"), {
      index: false,
      fallthrough: false,
      immutable: true,
      maxAge: "365d",
      setHeaders: (res) => {
        // Replaces the no-store every response starts with.
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
  );

  router.get(/.*/, (_req, res) => {
    res.sendFile(join(dir, "index.html"), {
      headers: { "Cache-Control": "no-store" },
    });
  });

  return router;
}
