import type { RequestHandler } from "express";
import type { Config } from "./config.js";
import { HttpError } from "./errors.js";

// The CSRF check (decision D21). The dashboard has no session of its own:
// the browser sends the SSO cookie with every request, including one a
// hostile page triggers. So a request that changes something must show it
// came from the dashboard's own pages.
//
// Browsers say where a request came from in Sec-Fetch-Site; only
// "same-origin" is accepted. "same-site" is refused too: another app on a
// sibling subdomain is a different origin. A browser too old to send
// Sec-Fetch-Site still sends Origin, which must be the dashboard's own.
// With neither header, the request is refused.

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function requireSameOrigin(config: Config): RequestHandler {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }
    const fetchSite = req.headers["sec-fetch-site"];
    const fromDashboard =
      fetchSite === undefined
        ? req.headers.origin === config.publicOrigin
        : fetchSite === "same-origin";
    if (!fromDashboard) {
      next(
        new HttpError(
          "forbidden",
          "Changes can only be made from the NextReception dashboard.",
        ),
      );
      return;
    }
    next();
  };
}
