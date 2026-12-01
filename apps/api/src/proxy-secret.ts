import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import type { Config } from "./config.js";
import { HttpError } from "./errors.js";
import type { Logger } from "./logger.js";

// Only Caddy may talk to the API (decision D24). Caddy runs on the host and
// reaches the API on a published port, which the deployer may publish beyond
// 127.0.0.1. Anyone else who can reach that port could send their own
// identity headers. So Caddy adds a secret header to every request it passes
// on (from its environment file), and a request without it is refused before
// anything else reads it.
//
// The header is ours, not forward auth's: Caddy sets it with header_up,
// which replaces any copy a client sends.

export const PROXY_SECRET_HEADER = "x-proxy-secret";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function requireProxySecret(
  config: Config,
  logger: Logger,
): RequestHandler {
  // Comparing fixed-length digests in constant time, so neither the time
  // taken nor a length check gives the secret away.
  const expected = digest(config.proxySecret);

  return (req, _res, next) => {
    const given = req.headers[PROXY_SECRET_HEADER];
    // Never passed further in: nothing after this point needs it.
    Reflect.deleteProperty(req.headers, PROXY_SECRET_HEADER);

    if (typeof given === "string" && timingSafeEqual(digest(given), expected)) {
      next();
      return;
    }
    logger.warn("Refused a request that didn't come through the proxy", {
      hadHeader: given !== undefined,
    });
    next(
      new HttpError(
        "forbidden",
        "This server only answers requests passed on by its proxy.",
      ),
    );
  };
}
