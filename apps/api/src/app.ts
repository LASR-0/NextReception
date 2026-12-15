import { randomUUID } from "node:crypto";
import express, { type Router } from "express";
import helmet from "helmet";
import type { Config } from "./config.js";
import { HttpError, createErrorHandler } from "./errors.js";
import { dashboardRoutes } from "./dashboard.js";
import { requireStaff } from "./identity.js";
import { NO_TOKEN } from "./kiosk-auth.js";
import { requireProxySecret } from "./proxy-secret.js";
import { requireSameOrigin } from "./same-origin.js";
import { type Logger, runWithRequestId } from "./logger.js";

export interface AppDependencies {
  logger: Logger;
  // The /api routes (routes/index.ts). Passed in, so tests can add their
  // own alongside.
  api?: Router;
  // The kiosk API (routes/kiosk.ts). Without one, every kiosk route is
  // refused for want of a device token.
  kiosk?: Router;
  // The host links' pages (routes/links.ts), under /links. Without them,
  // /links is not found.
  links?: Router;
  // Whether the API can do its job: in main.ts, whether the database
  // answers.
  isHealthy?: () => Promise<boolean>;
  // Told of each 500: in main.ts, the repeated-errors alert.
  onServerError?: () => void;
}

export function createApp(
  config: Config,
  {
    logger,
    api = express.Router(),
    kiosk = refuseKiosk(),
    links,
    isHealthy = () => Promise.resolve(true),
    onServerError,
  }: AppDependencies,
) {
  const app = express();
  app.disable("x-powered-by");
  // Caddy, on the same machine, sets X-Forwarded-For to the client's
  // address. Trusted only from loopback, so req.ip is the client's address
  // behind Caddy, and the sender's own otherwise.
  app.set("trust proxy", "loopback");

  // Security headers on every response, errors included, so this runs
  // first. The policy suits a JSON API: nothing loads, frames or is framed,
  // and no other origin may read a response (no CORS headers are ever
  // sent). The dashboard's pages get their own policy (dashboard.ts).
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          "default-src": ["'none'"],
          "base-uri": ["'none'"],
          "form-action": ["'none'"],
          "frame-ancestors": ["'none'"],
        },
      },
      // Caddy serves HTTPS; browsers must never fall back to plain HTTP.
      strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
      crossOriginResourcePolicy: { policy: "same-origin" },
      crossOriginOpenerPolicy: { policy: "same-origin" },
      referrerPolicy: { policy: "no-referrer" },
      xFrameOptions: { action: "deny" },
    }),
  );

  // Responses carry people's names and emails: no browser or proxy keeps a
  // copy. Static dashboard files get their own caching rules later (F).
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // A request id on every response, and on every log line the request
  // causes, so a person reporting an error and the server's lines for it
  // can be matched up. One line per request when it closes: the method, the
  // path without its query string (later links carry tokens there), the
  // status and the time taken, and for kiosk and link routes the client's
  // address, since no one is signed in there (to find what's guessing
  // pairing codes or links, say). A link's token is left out of its path.
  // Never headers or bodies.
  app.use((req, res, next) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);

    const started = performance.now();
    res.on("close", () => {
      const asSent = req.originalUrl.split("?")[0] ?? "";
      // Express routes paths case-insensitively, so these match them so.
      const isLink = LINK_PATH.test(asSent);
      const path = isLink ? "/links/[token]" : asSent;
      // Docker checks health every few seconds; keep that out of info.
      const log = path === "/health" ? logger.debug : logger.info;
      const noSignIn = /^\/api\/kiosk(\/|$)/i.test(path) || isLink;
      runWithRequestId(requestId, () => {
        log("Request", {
          method: req.method,
          path,
          status: res.statusCode,
          durationMs: Math.round(performance.now() - started),
          completed: res.writableFinished,
          ...(noSignIn && req.ip !== undefined ? { client: req.ip } : {}),
        });
      });
    });

    runWithRequestId(requestId, next);
  });

  // For Docker's healthcheck, which runs inside the container without
  // Caddy's secret, so it comes before the check. It says only "ok" or
  // "unavailable" (503, so Docker marks the container unhealthy). The Caddy
  // block doesn't route it.
  app.get("/health", async (_req, res) => {
    if (await isHealthy()) {
      res.json({ status: "ok" });
      return;
    }
    logger.warn("Health check failed: the database didn't answer");
    res.status(503).json({ status: "unavailable" });
  });

  // Everything else must come through Caddy (decision D24), checked before
  // any body is read.
  app.use(requireProxySecret(config, logger));

  // Request bodies are uncompressed JSON or nothing, but for a link page's
  // form (routes/links.ts reads it, also never decompressed). Refusing any
  // Content-Encoding here, as well as `inflate: false` below, means no
  // request body is ever decompressed, whatever its type: that closes the
  // Brotli path behind CVE-2026-111497. Caddy sends plain HTTP/1.1 bodies.
  app.use((req, _res, next) => {
    const encoding = req.headers["content-encoding"]?.trim().toLowerCase();
    const compressed = encoding !== undefined && encoding !== "identity";
    // An empty body (Content-Length: 0, as a bodiless fetch POST sends) is
    // no body. req.is() counts it as one, so it's checked here first.
    const hasBody =
      req.headers["transfer-encoding"] !== undefined ||
      (req.headers["content-length"] ?? "0") !== "0";
    const form =
      LINK_PATH.test(req.path) &&
      mediaType(req.headers["content-type"]) ===
        "application/x-www-form-urlencoded";
    if (compressed || (hasBody && !req.is("application/json") && !form)) {
      next(new HttpError("unsupported_media_type"));
      return;
    }
    next();
  });

  // JSON bodies up to BODY_LIMIT_BYTES, except the kiosk's sign-in, which
  // may carry a photo (D63), and an admin's image upload: each route reads
  // its own body, with a larger limit, only once the device's token and
  // rate limit, or the admin check, have let it through. Express matches routes without case or a trailing slash, so
  // this does too. A path that only looks like it (encoded, say) doesn't
  // reach that route, and one this misses is read here, with the smaller
  // limit, which the route then leaves alone. As express.json's own check
  // does, only a body sent as JSON is read: an empty POST with no type
  // stays without one.
  app.use(
    express.json({
      limit: config.bodyLimitBytes,
      inflate: false,
      type: (req) =>
        mediaType(req.headers["content-type"]) === "application/json" &&
        !OWN_BODY_LIMIT.some((route) =>
          route.test((req.url ?? "").split("?")[0] ?? ""),
        ),
    }),
  );

  // The kiosk API, for paired iPads with device tokens, never the
  // dashboard's sign-in. It ends in its own 404, so nothing under
  // /api/kiosk ever falls through to the dashboard's routes.
  app.use("/api/kiosk", kiosk, (_req, _res, next) => {
    next(new HttpError("not_found"));
  });

  if (links !== undefined) app.use("/links", links);

  // Everything else under /api is the dashboard's: changes must come from
  // its own pages, and every request from a signed-in staff member.
  app.use("/api", requireSameOrigin(config), requireStaff(config), api);

  // The built dashboard, when there is one (in the image). Caddy's sign-in
  // check covers it; the API's own identity check is for /api.
  if (config.dashboardDir !== null)
    app.use(dashboardRoutes(config.dashboardDir));

  app.use((_req, _res, next) => {
    next(new HttpError("not_found"));
  });

  app.use(createErrorHandler(logger, onServerError));

  return app;
}

// A Content-Type's media type, without parameters or case.
const mediaType = (header: string | undefined) =>
  (header ?? "").split(";")[0]?.trim().toLowerCase();

// A host link (routes/links.ts): anything under /links.
const LINK_PATH = /^\/links(\/|$)/i;

// The kiosk's sign-in route (routes/kiosk.ts), which reads its own body.
const KIOSK_SIGN_IN = /^\/api\/kiosk\/sign-in\/?$/i;
// An admin's image upload (Luke, 15 Dec), which may carry a phone's photo.
const IMAGE_UPLOAD = /^\/api\/images\/?$/i;
// The routes that read their own bodies, with larger limits.
const OWN_BODY_LIMIT = [KIOSK_SIGN_IN, IMAGE_UPLOAD];

// Kiosk routes when the app is given none, as in tests of other routes.
function refuseKiosk(): Router {
  const router = express.Router();
  router.use((_req, _res, next) => {
    next(new HttpError("unauthenticated", NO_TOKEN));
  });
  return router;
}
