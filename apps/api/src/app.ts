import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import type { Config } from "./config.js";
import { HttpError, errorHandler } from "./errors.js";

// Builds the Express app. The /api routes are passed in, so tests can mount
// their own and each work package adds its routes in one place.
export function createApp(config: Config, api: Router = express.Router()) {
  const app = express();
  app.disable("x-powered-by");

  // A request id on every response, so a person reporting an error and the
  // log lines for it can be matched up.
  app.use((_req, res, next) => {
    res.locals.requestId = randomUUID();
    res.setHeader("X-Request-Id", res.locals.requestId);
    next();
  });

  // Request bodies are uncompressed JSON or nothing. Refusing any
  // Content-Encoding here, as well as `inflate: false` below, means no
  // request body is ever decompressed, whatever its type: that closes the
  // Brotli path behind CVE-2026-111497. Caddy sends plain HTTP/1.1 bodies.
  app.use((req, _res, next) => {
    const encoding = req.headers["content-encoding"]?.trim().toLowerCase();
    const compressed = encoding !== undefined && encoding !== "identity";
    // req.is() is false only when there is a body and it isn't JSON.
    if (compressed || req.is("application/json") === false) {
      next(new HttpError("unsupported_media_type"));
      return;
    }
    next();
  });

  app.use(express.json({ limit: config.bodyLimitBytes, inflate: false }));

  // For Docker's healthcheck. Outside /api; the Caddy block (work package C)
  // doesn't route it.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Reserved for kiosk routes, which will authenticate with device tokens
  // (a later brief). Until then everything under it is refused, so nothing
  // can be mounted there by accident behind dashboard auth.
  app.use("/api/kiosk", (_req, _res, next) => {
    next(new HttpError("unauthenticated", "Kiosk routes need a device token."));
  });

  app.use("/api", api);

  app.use((_req, _res, next) => {
    next(new HttpError("not_found"));
  });

  app.use(errorHandler);

  return app;
}
